package com.bushsmp.superpower.proxy;

import com.velocitypowered.api.event.proxy.ProxyPingEvent;
import net.kyori.adventure.text.Component;
import org.slf4j.Logger;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Pulls the already-approved MOTD from the ANOBank Worker.
 * The ping event only reads an in-memory cache and never performs network I/O.
 */
final class MotdOverride implements AutoCloseable {
    private static final int MAX_MOTD_LENGTH = 140;
    private final Logger logger;
    private final URI endpoint;
    private final String token;
    private final HttpClient http;
    private final ScheduledExecutorService scheduler;
    private final AtomicReference<String> current = new AtomicReference<>("");

    private MotdOverride(Logger logger, URI endpoint, String token) {
        this.logger = logger;
        this.endpoint = endpoint;
        this.token = token;
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .version(HttpClient.Version.HTTP_1_1)
                .build();
        this.scheduler = Executors.newSingleThreadScheduledExecutor(task -> {
            Thread thread = new Thread(task, "SuperpowerPlugin-MOTD-Poller");
            thread.setDaemon(true);
            return thread;
        });
        scheduler.scheduleWithFixedDelay(this::pollSafely, 0, 30, TimeUnit.SECONDS);
        logger.info("ANOBank live MOTD polling enabled.");
    }

    static MotdOverride start(Logger logger) {
        String endpointText = System.getenv("ANOBANK_MOTD_CURRENT_URL");
        String token = System.getenv("ANOBANK_MOTD_RUNTIME_TOKEN");
        if (endpointText == null || endpointText.isBlank() || token == null || token.isBlank()) {
            logger.info("ANOBank live MOTD is not configured; retaining PaperProxy's configured MOTD.");
            return null;
        }
        try {
            URI endpoint = URI.create(endpointText.trim());
            if (!"https".equalsIgnoreCase(endpoint.getScheme()) || endpoint.getHost() == null
                    || endpoint.getUserInfo() != null || endpoint.getFragment() != null) {
                throw new IllegalArgumentException("MOTD endpoint must be an HTTPS URL without credentials or fragments.");
            }
            return new MotdOverride(logger, endpoint, token);
        } catch (RuntimeException exception) {
            logger.error("ANOBank MOTD endpoint is invalid; retaining PaperProxy's configured MOTD: {}",
                    exception.getMessage());
            return null;
        }
    }

    void apply(ProxyPingEvent event) {
        String value = current.get();
        if (value.isBlank()) return;
        event.setPing(event.getPing().asBuilder().description(Component.text(value)).build());
    }

    private void pollSafely() {
        try {
            HttpRequest request = HttpRequest.newBuilder(endpoint)
                    .timeout(Duration.ofSeconds(8))
                    .header("Authorization", "Bearer " + token)
                    .header("Accept", "text/plain")
                    .GET()
                    .build();
            HttpResponse<String> response = http.send(request,
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (response.statusCode() == 204) {
                current.set("");
                return;
            }
            if (response.statusCode() != 200) {
                logger.warn("ANOBank MOTD Worker returned HTTP {}; keeping the cached MOTD.", response.statusCode());
                return;
            }
            String candidate = response.body() == null ? "" : response.body().trim()
                    .replaceAll("[\\r\\n\\t]+", " ")
                    .replaceAll("\\s{2,}", " ");
            if (candidate.isEmpty() || candidate.length() > MAX_MOTD_LENGTH) {
                logger.warn("ANOBank MOTD Worker returned an empty or overlong value; keeping the cached MOTD.");
                return;
            }
            current.set(candidate);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
        } catch (Exception exception) {
            logger.debug("Could not refresh ANOBank MOTD; keeping cached value: {}", exception.getMessage());
        }
    }

    @Override
    public void close() {
        scheduler.shutdownNow();
    }
}
