package com.anobank.manager;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;

class TcpFailoverGatewayTest {
    @Test
    void acceptsZeroPortsInTrustedProxyV2Header() throws Exception {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");

        try (ServerSocket backend = new ServerSocket(0, 1, loopback);
             ServerSocket publicPortReservation = new ServerSocket(0, 1, loopback);
             ExecutorService executor = Executors.newSingleThreadExecutor()) {
            int publicPort = publicPortReservation.getLocalPort();
            publicPortReservation.close();

            Future<String> receivedProxyHeader = executor.submit(() -> {
                try (Socket accepted = backend.accept()) {
                    accepted.setSoTimeout(3000);
                    InputStream input = accepted.getInputStream();
                    ByteArrayOutputStream line = new ByteArrayOutputStream();
                    int value;
                    while ((value = input.read()) != -1) {
                        line.write(value);
                        if (value == '\n') break;
                    }
                    return line.toString(StandardCharsets.US_ASCII);
                }
            });

            try (TcpFailoverGateway gateway = new TcpFailoverGateway(
                    "127.0.0.1", publicPort,
                    "127.0.0.1", backend.getLocalPort(),
                    "127.0.0.1", 30000,
                    List.of("127.0.0.1/32"),
                    () -> { },
                    () -> { })) {
                gateway.paperProxyStarting();
                gateway.start();

                try (Socket client = new Socket(loopback, publicPort)) {
                    client.getOutputStream().write(proxyV2HeaderWithZeroPorts());
                    client.getOutputStream().write(new byte[] {
                            7, 0, 1, 1, 'a', 0, 0, 2
                    });
                    client.getOutputStream().flush();

                    assertEquals(
                            "PROXY TCP4 127.0.0.1 127.0.0.1 0 0\r\n",
                            receivedProxyHeader.get(3, TimeUnit.SECONDS)
                    );
                }
            }
        }
    }

    private static byte[] proxyV2HeaderWithZeroPorts() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream output = new DataOutputStream(bytes);
        output.write(new byte[] {
                '\r', '\n', '\r', '\n', 0, '\r', '\n', 'Q', 'U', 'I', 'T', '\n'
        });
        output.writeByte(0x21); // PROXY command, version 2.
        output.writeByte(0x11); // INET, STREAM.
        output.writeShort(12);  // IPv4 address block.
        output.write(new byte[] { 127, 0, 0, 1 }); // Source address.
        output.write(new byte[] { 127, 0, 0, 1 }); // Destination address.
        output.writeShort(0); // Unknown source port.
        output.writeShort(0); // Unknown destination port.
        return bytes.toByteArray();
    }
}
