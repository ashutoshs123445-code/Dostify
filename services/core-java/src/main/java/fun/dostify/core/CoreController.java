package fun.dostify.core;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

@RestController
@RequestMapping("/api")
public class CoreController {

    private static final long OTP_TTL_MS = 5 * 60 * 1000L;
    private static final long COOLDOWN_MS = 60 * 1000L;
    private static final int MAX_ATTEMPTS = 5;

    private final JavaMailSender mailSender;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, OtpRecord> otpStore = new ConcurrentHashMap<>();
    private final List<Map<String, Object>> callLogs = new CopyOnWriteArrayList<>();

    @Value("${spring.mail.username:}")
    private String mailUser;

    @Value("${dostify.turn.url:}")
    private String turnUrl;

    @Value("${dostify.turn.username:}")
    private String turnUsername;

    @Value("${dostify.turn.credential:}")
    private String turnCredential;

    @Value("${dostify.strict-gmail:true}")
    private boolean strictGmailOnly;

    public CoreController(JavaMailSender mailSender) {
        this.mailSender = mailSender;
    }

    private record OtpRecord(String hashHex, String saltHex, long expiresAtMs, long lastSentMs, int attempts) {}

    private boolean isValidEmail(String raw) {
        if (raw == null) return false;
        String email = raw.trim().toLowerCase(Locale.ROOT);
        if (!email.matches("^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$")) return false;
        return !strictGmailOnly || email.endsWith("@gmail.com") || email.endsWith("@googlemail.com");
    }

    private String hashWithSalt(String value, String saltHex) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update(saltHex.getBytes(StandardCharsets.UTF_8));
        byte[] digest = md.digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of(
                "ok", true,
                "service", "dostify-core-java",
                "runtime", "java-21-spring-boot",
                "emailConfigured", mailUser != null && !mailUser.isBlank(),
                "strictGmailOnly", strictGmailOnly,
                "turnConfigured", !turnUrl.isBlank() && !turnUsername.isBlank() && !turnCredential.isBlank(),
                "timestamp", Instant.now().toString()
        );
    }

    @GetMapping("/rtc/config")
    public Map<String, Object> rtcConfig() {
        List<Map<String, Object>> iceServers = new ArrayList<>();
        iceServers.add(Map.of("urls", List.of("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302")));

        boolean turnReady = !turnUrl.isBlank() && !turnUsername.isBlank() && !turnCredential.isBlank();
        if (turnReady) {
            List<String> urls = Arrays.stream(turnUrl.split(","))
                    .map(String::trim)
                    .filter(s -> !s.isEmpty())
                    .toList();
            iceServers.add(Map.of("urls", urls, "username", turnUsername, "credential", turnCredential));
        }

        return Map.of(
                "ok", true,
                "iceServers", iceServers,
                "turnConfigured", turnReady
        );
    }

    @PostMapping("/auth/send-otp")
    public ResponseEntity<Map<String, Object>> sendOtp(@RequestBody Map<String, String> body) {
        String email = String.valueOf(body.getOrDefault("email", "")).trim().toLowerCase(Locale.ROOT);
        if (!isValidEmail(email)) {
            return ResponseEntity.badRequest().body(Map.of("error", "Enter a valid @gmail.com address."));
        }
        if (mailUser == null || mailUser.isBlank()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .body(Map.of("error", "Configure GMAIL_USER and GMAIL_APP_PASSWORD on the server."));
        }

        long now = System.currentTimeMillis();
        OtpRecord prev = otpStore.get(email);
        if (prev != null && now - prev.lastSentMs() < COOLDOWN_MS) {
            long waitSec = (COOLDOWN_MS - (now - prev.lastSentMs()) + 999) / 1000;
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                    .body(Map.of("error", "Please wait " + waitSec + "s before requesting a new code."));
        }

        try {
            String otp = String.format("%06d", random.nextInt(1_000_000));
            byte[] salt = new byte[16];
            random.nextBytes(salt);
            StringBuilder saltHex = new StringBuilder();
            for (byte b : salt) saltHex.append(String.format("%02x", b));
            String hash = hashWithSalt(otp, saltHex.toString());

            otpStore.put(email, new OtpRecord(hash, saltHex.toString(), now + OTP_TTL_MS, now, 0));

            SimpleMailMessage msg = new SimpleMailMessage();
            msg.setFrom(mailUser);
            msg.setTo(email);
            msg.setSubject(otp + " is your Dostify sign-in code");
            msg.setText("Your Dostify 6-digit verification code is: " + otp + "\nIt expires in 5 minutes.");
            mailSender.send(msg);

            return ResponseEntity.ok(Map.of("ok", true, "expiresInSec", 300));
        } catch (Exception ex) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body(Map.of("error", "Could not send verification email."));
        }
    }

    @PostMapping("/auth/verify-otp")
    public ResponseEntity<Map<String, Object>> verifyOtp(@RequestBody Map<String, String> body) {
        String email = String.valueOf(body.getOrDefault("email", "")).trim().toLowerCase(Locale.ROOT);
        String otp = String.valueOf(body.getOrDefault("otp", "")).trim();
        if (!isValidEmail(email) || !otp.matches("^\\d{6}$")) {
            return ResponseEntity.badRequest().body(Map.of("error", "Enter a valid Gmail and 6-digit code."));
        }

        OtpRecord record = otpStore.get(email);
        if (record == null) {
            return ResponseEntity.badRequest().body(Map.of("error", "No active code found. Request a new one."));
        }
        long now = System.currentTimeMillis();
        if (record.expiresAtMs() < now) {
            otpStore.remove(email);
            return ResponseEntity.badRequest().body(Map.of("error", "Code expired. Request a new one."));
        }
        if (record.attempts() >= MAX_ATTEMPTS) {
            otpStore.remove(email);
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                    .body(Map.of("error", "Too many attempts. Request a new code."));
        }

        try {
            String computed = hashWithSalt(otp, record.saltHex());
            boolean matched = MessageDigest.isEqual(
                    computed.getBytes(StandardCharsets.UTF_8),
                    record.hashHex().getBytes(StandardCharsets.UTF_8)
            );
            if (!matched) {
                otpStore.put(email, new OtpRecord(
                        record.hashHex(),
                        record.saltHex(),
                        record.expiresAtMs(),
                        record.lastSentMs(),
                        record.attempts() + 1
                ));
                return ResponseEntity.badRequest().body(Map.of("error", "Incorrect 6-digit code."));
            }
            otpStore.remove(email);
            return ResponseEntity.ok(Map.of("ok", true, "email", email, "verified", true));
        } catch (Exception ex) {
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                    .body(Map.of("error", "Verification failed."));
        }
    }

    @GetMapping("/calls")
    public Map<String, Object> listCalls() {
        return Map.of("ok", true, "calls", callLogs);
    }

    @PostMapping("/calls")
    public ResponseEntity<Map<String, Object>> addCall(@RequestBody Map<String, Object> body) {
        String id = "c-" + UUID.randomUUID().toString().substring(0, 8);
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("id", id);
        entry.put("roomId", String.valueOf(body.getOrDefault("roomId", "direct")));
        entry.put("peerName", String.valueOf(body.getOrDefault("peerName", "Dostify Peer")));
        entry.put("kind", "video".equals(body.get("kind")) ? "video" : "audio");
        entry.put("direction", String.valueOf(body.getOrDefault("direction", "out")));
        entry.put("durationSec", body.getOrDefault("durationSec", 0));
        entry.put("createdAt", System.currentTimeMillis());
        callLogs.add(0, entry);
        if (callLogs.size() > 100) callLogs.remove(callLogs.size() - 1);
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("ok", true, "call", entry));
    }

    @DeleteMapping("/calls/{id}")
    public ResponseEntity<Map<String, Object>> deleteCall(@PathVariable String id) {
        boolean removed = callLogs.removeIf(c -> id.equals(c.get("id")));
        if (!removed) return ResponseEntity.notFound().build();
        return ResponseEntity.ok(Map.of("ok", true));
    }
}
