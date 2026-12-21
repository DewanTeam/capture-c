package com.anobank.manager;

import java.io.ByteArrayOutputStream;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Single public Minecraft TCP listener with PaperProxy -> Limbo failover.
 *
 * TCPShield/HAProxy PROXY v2 headers are only accepted from explicitly trusted
 * source CIDRs. Their client address is normalized into a PROXY v1 header for
 * PaperProxy. Direct clients get a synthetic PROXY v1 header from the actual
 * socket addresses. Limbo receives only the raw Minecraft stream; any trusted
 * inbound PROXY header is consumed before the relay begins.
 */
final class TcpFailoverGateway implements AutoCloseable {
    private static final byte[] PROXY_V2_SIGNATURE = new byte[] {
            '\r', '\n', '\r', '\n', 0, '\r', '\n', 'Q', 'U', 'I', 'T', '\n'
    };
    private static final int MAX_PROXY_V2_PAYLOAD = 4096;
    private static final int MAX_HANDSHAKE_PACKET_LENGTH = 2048;

    private final InetAddress bindAddress;
    private final int publicPort;
    private final InetSocketAddress paperProxyAddress;
    private final InetSocketAddress limboAddress;
    private final List<Cidr> trustedProxyCidrs;
    private final Runnable limboStarter;
    private final Runnable limboStopper;
    private final Object limboLifecycleLock = new Object();
    private final AtomicInteger activeLimboConnections = new AtomicInteger();
    private final java.util.concurrent.ScheduledExecutorService limboIdleScheduler =
            Executors.newSingleThreadScheduledExecutor(task -> {
                Thread thread = new Thread(task, "anobank-limbo-idle-stop");
                thread.setDaemon(true);
                return thread;
            });
    private ScheduledFuture<?> limboIdleStop;
    private final AtomicBoolean running = new AtomicBoolean();
    private final AtomicBoolean paperProxyDraining = new AtomicBoolean(true);
    private final Set<Socket> openSockets = ConcurrentHashMap.newKeySet();
    private final java.util.concurrent.ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();

    private volatile ServerSocket listener;
    private volatile Thread acceptThread;

    TcpFailoverGateway(String bindHost, int publicPort,
                      String paperProxyHost, int paperProxyPort,
                      String limboHost, int limboPort,
                      List<String> trustedProxyCidrs, Runnable limboStarter,
                      Runnable limboStopper) throws IOException {
        this.bindAddress = InetAddress.getByName(bindHost);
        this.publicPort = publicPort;
        this.paperProxyAddress = new InetSocketAddress(InetAddress.getByName(paperProxyHost), paperProxyPort);
        this.limboAddress = new InetSocketAddress(InetAddress.getByName(limboHost), limboPort);
        this.limboStarter = java.util.Objects.requireNonNull(limboStarter, "limboStarter");
        this.limboStopper = java.util.Objects.requireNonNull(limboStopper, "limboStopper");
        if (publicPort < 1 || publicPort > 65535 || paperProxyPort < 1 || paperProxyPort > 65535
                || limboPort < 1 || limboPort > 65535) {
            throw new IllegalArgumentException("Gateway ports must be between 1 and 65535.");
        }
        if (!paperProxyAddress.getAddress().isLoopbackAddress() || !limboAddress.getAddress().isLoopbackAddress()) {
            throw new IllegalArgumentException("Gateway backend addresses must be loopback addresses.");
        }
        List<Cidr> parsed = new ArrayList<>();
        for (String raw : trustedProxyCidrs == null ? List.<String>of() : trustedProxyCidrs) {
            try { parsed.add(Cidr.parse(raw)); }
            catch (Exception exception) {
                throw new IllegalArgumentException("Invalid trusted TCPShield CIDR '" + raw + "'.", exception);
            }
        }
        this.trustedProxyCidrs = List.copyOf(parsed);
    }

    void start() throws IOException {
        if (!running.compareAndSet(false, true)) return;
        ServerSocket server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(bindAddress, publicPort), 128);
        listener = server;
        acceptThread = new Thread(this::acceptLoop, "anobank-minecraft-gateway");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    void paperProxyStarting() {
        paperProxyDraining.set(false);
    }

    void paperProxyStopping() {
        if (paperProxyDraining.compareAndSet(false, true)) {
        }
    }

    String status() {
        return "{\"enabled\":" + running.get()
                + ",\"publicPort\":" + publicPort
                + ",\"paperProxyDraining\":" + paperProxyDraining.get()
                + ",\"paperProxy\":" + quote(paperProxyAddress.toString())
                + ",\"limbo\":" + quote(limboAddress.toString())
                + ",\"trustedProxyCidrs\":" + trustedProxyCidrs.size() + "}";
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                Socket client = listener.accept();
                client.setTcpNoDelay(true);
                client.setSoTimeout(1500);
                openSockets.add(client);
                workers.execute(() -> handleClient(client));
            } catch (IOException exception) {
                if (running.get()) System.err.println("[gateway] accept error: " + safeMessage(exception));
            }
        }
    }

    private void handleClient(Socket client) {
        boolean limboSession = false;
        try {
            ClientAddress clientAddress = normalizeIncomingProxyHeader(client);
            client.setSoTimeout(0);

            Socket backend = null;
            boolean usePaperProxy = !paperProxyDraining.get();
            if (usePaperProxy) {
                backend = connectBackend(paperProxyAddress);
                if (backend != null) {
                    try {
                        writeProxyHeader(clientAddress, backend);
                    } catch (IOException exception) {
                        System.err.println("[gateway] PaperProxy PROXY header write failed; trying Limbo: " + safeMessage(exception));
                        closeQuietly(backend);
                        backend = null;
                    }
                }
            }

            if (backend == null) {
                if (!beginLimboSession()) return;
                limboSession = true;
                backend = connectLimboWhenReady();
                if (backend == null) {
                    System.err.println("[gateway] Limbo did not become ready after the failover start request.");
                    return;
                }
            }

            openSockets.add(backend);
            relay(client, backend, clientAddress.stream);
        } catch (SecurityException exception) {
            System.err.println("[gateway] rejected untrusted or malformed PROXY header from "
                    + client.getInetAddress().getHostAddress() + ": " + safeMessage(exception));
        } catch (IncompleteMinecraftHandshakeException | InvalidMinecraftHandshakeException | SocketTimeoutException ignored) {
            // Port checks, scanners and clients that disconnect during the first packet are normal.
            // Drop them here without sending partial/invalid data to PaperProxy or PacketEvents.
        } catch (IOException exception) {
            if (running.get()) System.err.println("[gateway] connection relay error: " + safeMessage(exception));
        } finally {
            closeQuietly(client);
            openSockets.remove(client);
            openSockets.removeIf(Socket::isClosed);
            if (limboSession) endLimboSession();
        }
    }

    private boolean beginLimboSession() {
        synchronized (limboLifecycleLock) {
            if (limboIdleStop != null) {
                limboIdleStop.cancel(false);
                limboIdleStop = null;
            }
            try {
                limboStarter.run();
                activeLimboConnections.incrementAndGet();
                return true;
            } catch (RuntimeException startError) {
                System.err.println("[gateway] Limbo start request failed: " + safeMessage(startError));
                return false;
            }
        }
    }

    private void endLimboSession() {
        synchronized (limboLifecycleLock) {
            int remaining = activeLimboConnections.decrementAndGet();
            if (remaining < 0) {
                activeLimboConnections.set(0);
                System.err.println("[gateway] Limbo connection counter underflow was corrected.");
                return;
            }
            if (remaining == 0 && running.get()) {
                if (limboIdleStop != null) limboIdleStop.cancel(false);
                limboIdleStop = limboIdleScheduler.schedule(() -> {
                    synchronized (limboLifecycleLock) {
                        limboIdleStop = null;
                        if (!running.get() || activeLimboConnections.get() != 0) return;
                        try {
                            limboStopper.run();
                        } catch (RuntimeException stopError) {
                            System.err.println("[gateway] Limbo idle stop failed: " + safeMessage(stopError));
                        }
                    }
                }, 45, TimeUnit.SECONDS);
            }
        }
    }

    /**
     * Peek the stream prefix without losing Minecraft bytes. Only verified
     * TCPShield peers may provide a v2 address. An untrusted peer attempting
     * PROXY protocol is rejected rather than treating forged metadata as game data.
     */
    private ClientAddress normalizeIncomingProxyHeader(Socket client) throws IOException {
        InputStream raw = client.getInputStream();
        java.io.PushbackInputStream input = new java.io.PushbackInputStream(raw, MAX_HANDSHAKE_PACKET_LENGTH + 5 + PROXY_V2_SIGNATURE.length);
        client.setSoTimeout(1500);
        byte[] prefix = input.readNBytes(1);
        if (prefix.length == 0) throw new IncompleteMinecraftHandshakeException("client closed before Minecraft handshake");
        input.unread(prefix);
        InetAddress peer = client.getInetAddress();
        boolean trustedProxyPeer = isTrustedProxy(peer);
        if (prefix[0] != PROXY_V2_SIGNATURE[0]) {
            if (trustedProxyPeer) {
                throw new SecurityException("trusted TCPShield source " + peer.getHostAddress()
                        + " did not send the required PROXYv2 header");
            }
            validateMinecraftHandshake(input);
            return ClientAddress.direct(client, input);
        }

        byte[] signature = input.readNBytes(PROXY_V2_SIGNATURE.length);
        if (!Arrays.equals(signature, PROXY_V2_SIGNATURE)) {
            input.unread(signature);
            if (trustedProxyPeer) {
                throw new SecurityException("trusted TCPShield source " + peer.getHostAddress()
                        + " sent an invalid PROXYv2 signature");
            }
            validateMinecraftHandshake(input);
            return ClientAddress.direct(client, input);
        }

        if (!trustedProxyPeer) {
            throw new SecurityException("source " + peer.getHostAddress() + " is not in configured TCPShield CIDRs");
        }

        DataInputStream data = new DataInputStream(input);
        int verCmd = data.readUnsignedByte();
        int familyProtocol = data.readUnsignedByte();
        int length = data.readUnsignedShort();
        if ((verCmd >>> 4) != 2 || (verCmd & 0x0F) != 1) {
            throw new SecurityException("unsupported PROXYv2 version/command");
        }
        if (length > MAX_PROXY_V2_PAYLOAD) throw new SecurityException("PROXYv2 payload exceeds " + MAX_PROXY_V2_PAYLOAD + " bytes");
        byte[] payload = data.readNBytes(length);
        if (payload.length != length) throw new EOFException("truncated PROXYv2 payload");

        int protocol = familyProtocol & 0x0F;
        int family = familyProtocol >>> 4;
        if (protocol != 1) throw new SecurityException("PROXYv2 transport is not STREAM/TCP");

        int addressLength;
        if (family == 1) addressLength = 12; // IPv4: src(4), dst(4), ports(4)
        else if (family == 2) addressLength = 36; // IPv6: src(16), dst(16), ports(4)
        else throw new SecurityException("unsupported PROXYv2 address family " + family);
        if (length < addressLength) throw new SecurityException("PROXYv2 address block is truncated");

        int ipLength = family == 1 ? 4 : 16;
        byte[] sourceBytes = Arrays.copyOfRange(payload, 0, ipLength);
        byte[] destinationBytes = Arrays.copyOfRange(payload, ipLength, ipLength * 2);
        InetAddress source = InetAddress.getByAddress(sourceBytes);
        InetAddress destination = InetAddress.getByAddress(destinationBytes);
        int sourcePort = unsignedShort(payload, ipLength * 2);
        int destinationPort = unsignedShort(payload, ipLength * 2 + 2);
        // PROXY protocol uses zero when a source or destination port is unknown.
        // Preserve the 16-bit values instead of rejecting an otherwise valid TCP header.

        validateMinecraftHandshake(input);
        return new ClientAddress(input, source, destination, sourcePort, destinationPort, true);
    }

    static void validateMinecraftHandshake(java.io.PushbackInputStream input) throws IOException {
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        int packetLength = readVarInt(input, captured);
        if (packetLength < 7 || packetLength > MAX_HANDSHAKE_PACKET_LENGTH)
            throw new InvalidMinecraftHandshakeException("invalid handshake packet length");
        byte[] payload = input.readNBytes(packetLength);
        if (payload.length != packetLength)
            throw new IncompleteMinecraftHandshakeException("client disconnected during Minecraft handshake");
        captured.write(payload);

        DataInputStream frame = new DataInputStream(new ByteArrayInputStream(payload));
        try {
            int packetId = readVarInt(frame, null);
            if (packetId != 0) throw new InvalidMinecraftHandshakeException("unexpected first Minecraft packet id");
            readVarInt(frame, null); // Protocol version is intentionally not restricted.
            int hostLength = readVarInt(frame, null);
            if (hostLength < 1 || hostLength > 1024 || frame.available() < hostLength + 3)
                throw new InvalidMinecraftHandshakeException("invalid handshake server-address length");
            frame.skipNBytes(hostLength);
            frame.readUnsignedShort(); // Server port.
            int nextState = readVarInt(frame, null);
            if (nextState < 1 || nextState > 3 || frame.available() != 0)
                throw new InvalidMinecraftHandshakeException("invalid Minecraft handshake next-state");
        } catch (IncompleteMinecraftHandshakeException exception) {
            throw new InvalidMinecraftHandshakeException("malformed Minecraft handshake", exception);
        }

        input.unread(captured.toByteArray());
    }

    private static int readVarInt(InputStream input, ByteArrayOutputStream captured) throws IOException {
        int result = 0;
        for (int position = 0; position < 5; position++) {
            int value = input.read();
            if (value < 0) throw new IncompleteMinecraftHandshakeException("incomplete Minecraft handshake");
            if (captured != null) captured.write(value);
            result |= (value & 0x7F) << (position * 7);
            if ((value & 0x80) == 0) return result;
        }
        throw new InvalidMinecraftHandshakeException("Minecraft handshake VarInt is too long");
    }

    private static final class IncompleteMinecraftHandshakeException extends EOFException {
        private static final long serialVersionUID = 1L;
        IncompleteMinecraftHandshakeException(String message) { super(message); }
    }

    private static final class InvalidMinecraftHandshakeException extends IOException {
        private static final long serialVersionUID = 1L;
        InvalidMinecraftHandshakeException(String message) { super(message); }
        InvalidMinecraftHandshakeException(String message, Throwable cause) { super(message, cause); }
    }

    private boolean isTrustedProxy(InetAddress address) {
        for (Cidr cidr : trustedProxyCidrs) if (cidr.matches(address)) return true;
        return false;
    }

    private static int unsignedShort(byte[] value, int offset) {
        return ((value[offset] & 0xFF) << 8) | (value[offset + 1] & 0xFF);
    }

    private Socket connectLimboWhenReady() {
        long deadline = System.nanoTime() + 20_000_000_000L;
        do {
            Socket backend = connectBackend(limboAddress);
            if (backend != null) return backend;
            try {
                Thread.sleep(300L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return null;
            }
        } while (running.get() && System.nanoTime() < deadline);
        return null;
    }

    private static Socket connectBackend(InetSocketAddress address) {
        Socket socket = new Socket();
        try {
            socket.setTcpNoDelay(true);
            socket.connect(address, 350);
            return socket;
        } catch (IOException exception) {
            closeQuietly(socket);
            return null;
        }
    }

    private static void writeProxyHeader(ClientAddress client, Socket backend) throws IOException {
        InetAddress source = client.source;
        InetAddress destination = client.destination;
        String protocol;
        if (source instanceof Inet4Address && destination instanceof Inet4Address) protocol = "TCP4";
        else if (source instanceof Inet6Address && destination instanceof Inet6Address) protocol = "TCP6";
        else throw new IOException("source and destination address families do not match");

        String header = "PROXY " + protocol + " " + cleanAddress(source) + " " + cleanAddress(destination)
                + " " + client.sourcePort + " " + client.destinationPort + "\r\n";
        OutputStream output = backend.getOutputStream();
        output.write(header.getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private static String cleanAddress(InetAddress address) {
        return address.getHostAddress().replaceFirst("%.*$", "");
    }

    private static void relay(Socket client, Socket backend, InputStream normalizedClientInput) throws IOException {
        CountDownLatch completed = new CountDownLatch(2);
        workersStart(normalizedClientInput, client, backend, completed);
        workersStart(backend.getInputStream(), backend, client, completed);
        try { completed.await(); }
        catch (InterruptedException exception) { Thread.currentThread().interrupt(); }
        finally { closeQuietly(client); closeQuietly(backend); }
    }

    private static void workersStart(InputStream input, Socket source, Socket destination, CountDownLatch completed) {
        Thread.startVirtualThread(() -> {
            try {
                OutputStream output = destination.getOutputStream();
                byte[] buffer = new byte[16 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) { output.write(buffer, 0, read); output.flush(); }
            } catch (IOException ignored) {
                // Closing one direction is normal when a Minecraft client disconnects.
            } finally {
                try { destination.shutdownOutput(); } catch (IOException ignored) { }
                completed.countDown();
            }
        });
    }

    private record ClientAddress(InputStream stream, InetAddress source, InetAddress destination,
                                 int sourcePort, int destinationPort, boolean proxied) {
        static ClientAddress direct(Socket socket, InputStream stream) {
            return new ClientAddress(stream, socket.getInetAddress(), socket.getLocalAddress(),
                    socket.getPort(), socket.getLocalPort(), false);
        }
    }

    private record Cidr(InetAddress network, int prefixBits) {
        static Cidr parse(String value) throws IOException {
            if (value == null || value.isBlank()) throw new IllegalArgumentException("CIDR is blank");
            String normalized = value.trim();
            while (normalized.startsWith("\"") || normalized.startsWith("'")) normalized = normalized.substring(1).trim();
            while (normalized.endsWith("\"") || normalized.endsWith("'")) normalized = normalized.substring(0, normalized.length() - 1).trim();
            String[] pieces = normalized.split("/", -1);
            if (!pieces[0].matches("[0-9A-Fa-f:.]+"))
                throw new IllegalArgumentException("CIDR address must be a numeric IPv4 or IPv6 literal");
            InetAddress network = InetAddress.getByName(pieces[0]);
            int bits = network.getAddress().length * 8;
            int prefix = pieces.length == 1 ? bits : Integer.parseInt(pieces[1]);
            if (pieces.length > 2 || prefix < 0 || prefix > bits) throw new IllegalArgumentException("Invalid CIDR prefix");
            return new Cidr(network, prefix);
        }
        boolean matches(InetAddress candidate) {
            byte[] a = network.getAddress(), b = candidate.getAddress();
            if (a.length != b.length) return false;
            int full = prefixBits / 8, rem = prefixBits % 8;
            for (int i = 0; i < full; i++) if (a[i] != b[i]) return false;
            if (rem == 0) return true;
            int mask = (0xFF << (8 - rem)) & 0xFF;
            return ((a[full] & 0xFF) & mask) == ((b[full] & 0xFF) & mask);
        }
    }

    private static void closeQuietly(Socket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (IOException ignored) { }
    }

    private static String safeMessage(Exception exception) {
        String message = exception.getMessage();
        return message == null || message.isBlank() ? exception.getClass().getSimpleName() : message;
    }

    private static String quote(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    @Override
    public void close() {
        if (!running.compareAndSet(true, false)) return;
        synchronized (limboLifecycleLock) {
            if (limboIdleStop != null) limboIdleStop.cancel(false);
            limboIdleStop = null;
        }
        limboIdleScheduler.shutdownNow();
        try { if (listener != null) listener.close(); } catch (IOException ignored) { }
        openSockets.forEach(TcpFailoverGateway::closeQuietly);
        workers.shutdownNow();
    }
}