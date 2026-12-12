package com.yiyu.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** Native encrypted transport for background long-poll, notification mirroring, and WebView key sharing. */
final class LinkBackgroundClient {
    private static final long NOTIFY_TTL = 86_400_000L;
    private static final long REPLY_TTL = 600_000L;
    private static final String CHANNEL_INCOMING = "yiyu-link-incoming";
    private static final String BG_EVENTS_PREF = "yiyu_link_bg_events";
    private static final String PEER_PINS_PREF = "yiyu_link_peer_pins";

    private static final Object KEY_LOCK = new Object();
    private static final Object CONFIG_LOCK = new Object();
    private static volatile long lastRegisteredAt;

    private static final Map<String, byte[]> AES_CACHE = Collections.synchronizedMap(
        new LinkedHashMap<>(16, 0.75f, true) {
            @Override protected boolean removeEldestEntry(Map.Entry<String, byte[]> eldest) { return size() > 16; }
        }
    );
    private static final Set<String> PROCESSED_IDS = Collections.synchronizedSet(new HashSet<>());
    private static final Map<String, PendingFile> PENDING_FILES = new ConcurrentHashMap<>();

    private static final class PendingFile {
        final String id, from, to, name, mime, digest;
        final long expires, size;
        PendingFile(String id, String from, String to, long expires, String name, String mime, long size, String digest) {
            this.id = id; this.from = from; this.to = to; this.expires = expires;
            this.name = name; this.mime = mime; this.size = size; this.digest = digest;
        }
    }

    private LinkBackgroundClient() {}

    private static JSONObject loadKeyPair(Context context) throws Exception {
        synchronized (KEY_LOCK) {
            if (SecretStore.existsRaw(context, SecretStore.LINK_KEY)) {
                return new JSONObject(SecretStore.readRaw(context, SecretStore.LINK_KEY));
            }
            String[] kp = LinkNativeCrypto.generateKeyPairStrings();
            JSONObject obj = new JSONObject().put("priv", kp[0]).put("pub", kp[1]);
            SecretStore.saveRaw(context, SecretStore.LINK_KEY, obj.toString(), null);
            return obj;
        }
    }

    static String getPublicKey(Context context) {
        try {
            return loadKeyPair(context).getString("pub");
        } catch (Exception ignored) {
            return "";
        }
    }

    static boolean syncConfig(Context context, String json) {
        try {
            JSONObject config = new JSONObject(json);
            if (!config.optString("url").startsWith("https://") || config.optString("token").isEmpty()
                    || !config.optString("space").matches("[a-f0-9-]{36}") || !config.optString("device").matches("[a-f0-9-]{36}")
                    || config.optString("key").isEmpty()) return false;
            synchronized (CONFIG_LOCK) {
                JSONObject previous = readConfig(context);
                boolean same = sameConfig(previous, config);
                JSONObject peers = config.optJSONObject("peers");
                if (peers == null && same) {
                    JSONObject known = previous.optJSONObject("peers");
                    if (known != null) config.put("peers", known);
                } else if (peers != null && !pinPeers(context, peers)) return false;
                if (previous == null || !previous.toString().equals(config.toString())) {
                    SecretStore.saveRaw(context, SecretStore.LINK_CFG, config.toString(), null);
                }
                if (!same) {
                    AES_CACHE.clear();
                    lastRegisteredAt = 0L;
                }
            }
            LinkRemoteTasks.flushSoon(context);
            return true;
        } catch (Exception unavailable) { return false; }
    }

    private static boolean pinPeers(Context context, JSONObject peers) {
        SharedPreferences pins = context.getSharedPreferences(PEER_PINS_PREF, Context.MODE_PRIVATE);
        SharedPreferences.Editor editor = pins.edit();
        boolean dirty = false;
        for (Iterator<String> it = peers.keys(); it.hasNext(); ) {
            String id = it.next();
            JSONObject peer = peers.optJSONObject(id);
            String key = peer == null ? "" : peer.optString("publicKey");
            if (id.matches("[a-f0-9-]{36}") && key.matches("[A-Za-z0-9+/]{87}=") && !pins.contains(id)) {
                editor.putString(id, key);
                dirty = true;
            }
        }
        return !dirty || editor.commit();
    }

    private static boolean sameConfig(JSONObject left, JSONObject right) {
        return left != null && right != null && left.optString("url").equals(right.optString("url"))
            && left.optString("space").equals(right.optString("space")) && left.optString("device").equals(right.optString("device"))
            && left.optString("token").equals(right.optString("token")) && left.optString("key").equals(right.optString("key"));
    }

    static boolean clearConfig(Context context) {
        synchronized (CONFIG_LOCK) {
            AES_CACHE.clear();
            lastRegisteredAt = 0L;
            try { SecretStore.saveRaw(context, SecretStore.LINK_CFG, "", null); return true; }
            catch (Exception unavailable) { return false; }
        }
    }

    static JSONObject readConfig(Context context) {
        try {
            if (!SecretStore.existsRaw(context, SecretStore.LINK_CFG)) return null;
            return new JSONObject(SecretStore.readRaw(context, SecretStore.LINK_CFG));
        } catch (Exception ignored) {
            return null;
        }
    }

    private static byte[] derivePeerAesKey(Context context, JSONObject cfg, String peerId, String peerPublicKey) throws Exception {
        String space = cfg.getString("space");
        String device = cfg.getString("device");
        String groupKey = cfg.getString("key");
        String cacheKey = space + "|" + device + "|" + peerId + "|" + peerPublicKey + "|" + groupKey.hashCode();
        byte[] cached = AES_CACHE.get(cacheKey);
        if (cached != null) return cached;
        JSONObject kp = loadKeyPair(context);
        PrivateKey priv = LinkNativeCrypto.privateKey(kp.getString("priv"));
        byte[] derived = LinkNativeCrypto.deriveLinkKey(priv, peerPublicKey, groupKey, space, device, peerId);
        AES_CACHE.put(cacheKey, derived);
        return derived;
    }

    static String sealForPeer(Context context, String peerId, String peerPublicKey, String aadB64, String dataB64) {
        try {
            JSONObject cfg = readConfig(context);
            if (cfg == null) return "";
            byte[] aes = derivePeerAesKey(context, cfg, peerId, peerPublicKey);
            String[] sealed = LinkNativeCrypto.seal(aes, LinkNativeCrypto.decode(aadB64), LinkNativeCrypto.decode(dataB64));
            return new JSONObject().put("iv", sealed[0]).put("body", sealed[1]).toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    static String openFromPeer(Context context, String peerId, String peerPublicKey, String aadB64, String ivB64, String bodyB64) {
        try {
            JSONObject cfg = readConfig(context);
            if (cfg == null) return "";
            byte[] aes = derivePeerAesKey(context, cfg, peerId, peerPublicKey);
            byte[] plain = LinkNativeCrypto.open(aes, LinkNativeCrypto.decode(aadB64), ivB64, bodyB64);
            return new JSONObject().put("data", LinkNativeCrypto.encode(plain)).toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    static void sendNotification(Context context, String pkg, String app, String title, String text, String sbnKey, boolean canReply, long at) {
        JSONObject cfg = readConfig(context);
        if (cfg == null) return;
        JSONObject peers = cfg.optJSONObject("peers");
        if (peers == null || peers.length() == 0) return;
        try {
            JSONObject payload = new JSONObject()
                .put("type", "notification")
                .put("app", app)
                .put("pkg", pkg)
                .put("title", title)
                .put("text", text)
                .put("at", at)
                .put("key", sbnKey)
                .put("canReply", canReply);
            byte[] plain = payload.toString().getBytes(StandardCharsets.UTF_8);
            String from = cfg.getString("device");
            for (Iterator<String> it = peers.keys(); it.hasNext(); ) {
                String peerId = it.next();
                JSONObject peer = peers.optJSONObject(peerId);
                String peerPub = peer != null ? peer.optString("publicKey", "") : "";
                if (peerPub.isEmpty()) continue;
                try {
                    String routeId = UUID.randomUUID().toString();
                    long expires = System.currentTimeMillis() + NOTIFY_TTL;
                    byte[] aad = LinkNativeCrypto.eventContext(routeId, from, peerId, expires);
                    byte[] aes = derivePeerAesKey(context, cfg, peerId, peerPub);
                    String[] sealed = LinkNativeCrypto.seal(aes, aad, plain);
                    JSONObject envelope = new JSONObject()
                        .put("v", 1).put("id", routeId).put("from", from).put("to", peerId).put("expires", expires)
                        .put("iv", sealed[0]).put("body", sealed[1]);
                    callHub(cfg, new JSONObject().put("v", 1).put("operation", "send").put("envelope", envelope), 12_000);
                } catch (Exception ignored) { }
            }
        } catch (Exception ignored) { }
    }

    static void pollOnce(Context context, int waitMs) throws Exception {
        JSONObject cfg = readConfig(context);
        if (cfg == null) throw new IllegalStateException("missing link config");
        long now = System.currentTimeMillis();
        if (now - lastRegisteredAt > 45_000L) {
            registerSelf(context, cfg);
            lastRegisteredAt = now;
        }
        String respStr = callHub(cfg, new JSONObject().put("v", 1).put("operation", "poll").put("ack", new JSONArray()).put("wait", waitMs), waitMs + 12_000);
        JSONObject resp = new JSONObject(respStr);
        if (!cfg.getString("space").equals(resp.optString("space"))) throw new IllegalStateException("unexpected hub space");
        updatePeersFromResponse(context, cfg, resp.optJSONArray("peers"));

        LinkRemoteTasks.flushSoon(context);
        JSONArray events = resp.optJSONArray("events");
        if (events == null || events.length() == 0) return;
        JSONArray acks = new JSONArray();
        String myId = cfg.getString("device");
        for (int i = 0; i < events.length(); i++) {
            JSONObject env = events.optJSONObject(i);
            if (env == null) continue;
            String id = env.optString("id", "");
            String from = env.optString("from", "");
            String to = env.optString("to", "");
            long expires = env.optLong("expires", 0L);
            if (env.optInt("v") != 1 || !id.matches("[a-f0-9-]{36}") || !from.matches("[a-f0-9-]{36}")
                    || !myId.equals(to) || from.equals(to) || expires <= System.currentTimeMillis()) continue;
            if (PROCESSED_IDS.contains(id) || handleIncomingEnvelope(context, cfg, env, from, id, expires)) {
                acks.put(id);
                if (PROCESSED_IDS.size() > 200) PROCESSED_IDS.clear();
                PROCESSED_IDS.add(id);
            }
        }
        if (acks.length() > 0) {
            callHub(cfg, new JSONObject().put("v", 1).put("operation", "poll").put("ack", acks), 10_000);
        }
    }

    private static void registerSelf(Context context, JSONObject cfg) throws Exception {
        String[] actions = BuildConfig.PRIVATE_PHONE_USE
            ? new String[]{"open_app", "open_url", "assist", "notify_reply", "request_file"}
            : new String[]{"open_app", "open_url", "notify_reply", "request_file"};
        String pub = getPublicKey(context);
        String name = cfg.optString("name", "随身手机").trim();
        if (name.isEmpty()) name = "随身手机";
        if (name.length() > 60) name = name.substring(0, 60);
        String idJson = LinkNativeCrypto.buildIdentityJson(cfg.getString("space"), cfg.getString("device"), pub, name, "android", actions);
        String mac = LinkNativeCrypto.hmacConfig(cfg.getString("key"), "device-link-identity", idJson);
        String body = "{\"v\":1,\"operation\":\"register\",\"identity\":{\"value\":" + idJson + ",\"mac\":" + LinkNativeCrypto.jsonQuote(mac) + "}}";
        callHubRaw(cfg.getString("url"), cfg.getString("token"), body, 12_000);
    }

    private static boolean handleIncomingEnvelope(Context context, JSONObject cfg, JSONObject env, String from, String id, long expires) {
        try {
            String peerPub = peerKey(context, cfg, from);
            if (peerPub.isEmpty()) return false;
            byte[] aad = LinkNativeCrypto.eventContext(id, from, cfg.getString("device"), expires);
            byte[] aes = derivePeerAesKey(context, cfg, from, peerPub);
            byte[] plain = LinkNativeCrypto.open(aes, aad, env.optString("iv", ""), env.optString("body", ""));
            JSONObject payload = new JSONObject(new String(plain, StandardCharsets.UTF_8));
            String type = payload.optString("type", "");
            if ("notify_reply".equals(type)) {
                String nId = payload.optString("notificationId", "");
                NotificationMirrorService.ReplyResult outcome = NotificationMirrorService.reply(context, payload.optString("key", ""), payload.optString("text", ""));
                sendEncrypted(context, cfg, from, new JSONObject().put("type", "notify_reply_status").put("notificationId", nId).put("ok", outcome.ok).put("note", outcome.note), REPLY_TTL);
            } else if ("snippet".equals(type)) {
                String text = payload.optString("text", "");
                postIncomingNotification(context, "收到跨端随手记", text, null);
                recordBgEvent(context, new JSONObject().put("kind", "snippet").put("from", from).put("text", text).put("at", System.currentTimeMillis()));
            } else if ("file".equals(type)) {
                PendingFile pf = new PendingFile(id, from, cfg.getString("device"), expires,
                    payload.optString("name", "file.bin"), payload.optString("mime", "application/octet-stream"),
                    payload.optLong("size", 0L), payload.optString("digest", ""));
                PENDING_FILES.put(id, pf);
                if (pf.size == 0L) downloadAndSaveFile(context, cfg, pf);
            } else if ("file_status".equals(type) && "uploaded".equals(payload.optString("state", ""))) {
                PendingFile pf = PENDING_FILES.remove(payload.optString("file", ""));
                if (pf != null) downloadAndSaveFile(context, cfg, pf);
            } else if ("task".equals(type)) {
                String action = payload.optString("action");
                return LinkRemoteTasks.nativeAction(action)
                    ? LinkRemoteTasks.accept(context, id, from, expires, action, payload.optString("goal"),
                        payload.optBoolean("confirmedBySender", false), null)
                    : LinkBufferedInbox.retain(context, cfg, env);
            } else if ("cancel".equals(type)) {
                boolean cancelled = LinkRemoteTasks.cancel(context, payload.optString("task"), from, expires);
                return cancelled && LinkBufferedInbox.retain(context, cfg, env);
            } else {
                return LinkBufferedInbox.retain(context, cfg, env);
            }
            return true;
        } catch (Exception unavailable) {
            android.util.Log.w("YiyuLink", "Incoming envelope deferred");
            return false;
        }
    }

    private static void downloadAndSaveFile(Context context, JSONObject cfg, PendingFile pf) {
        try {
            JSONObject peer = cfg.optJSONObject("peers") != null ? cfg.optJSONObject("peers").optJSONObject(pf.from) : null;
            String peerPub = peer != null ? peer.optString("publicKey", "") : "";
            if (peerPub.isEmpty()) return;
            String stateStr = callHub(cfg, new JSONObject().put("v", 1).put("operation", "file_state").put("file", pf.id), 12_000);
            JSONObject state = new JSONObject(stateStr);
            if (state.optBoolean("closed", false)) return;
            int total = state.optInt("total", 0);
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(pf.size, 8 * 1024 * 1024));
            byte[] aes = derivePeerAesKey(context, cfg, pf.from, peerPub);
            for (int index = 0; index < total; index++) {
                String getStr = callHub(cfg, new JSONObject().put("v", 1).put("operation", "file_get").put("file", pf.id).put("index", index), 15_000);
                JSONObject part = new JSONObject(getStr).optJSONObject("part");
                if (part == null) return;
                byte[] aad = LinkNativeCrypto.partContext(pf.id, pf.from, pf.to, pf.expires, index);
                out.write(LinkNativeCrypto.open(aes, aad, part.getString("iv"), part.getString("body")));
            }
            byte[] all = out.toByteArray();
            if (all.length != pf.size || !LinkNativeCrypto.sha256Hex(all).equals(pf.digest)) {
                sendEncrypted(context, cfg, pf.from, new JSONObject().put("type", "file_status").put("file", pf.id).put("state", "rejected").put("text", "文件完整性校验失败。"), REPLY_TTL);
                return;
            }
            JSONObject saved = DeviceLinkActions.saveBytesToDownloads(context, pf.name, pf.mime, all);
            sendEncrypted(context, cfg, pf.from, new JSONObject().put("type", "file_status").put("file", pf.id).put("state", "verified").put("text", "接收设备已自动落盘保存。"), REPLY_TTL);
            try { callHub(cfg, new JSONObject().put("v", 1).put("operation", "file_close").put("file", pf.id), 8_000); } catch (Exception ignored) { }
            postIncomingNotification(context, "已自动保存跨端文件", pf.name + " → Download/一隅", saved.optString("uri", ""));
            recordBgEvent(context, new JSONObject().put("kind", "file").put("from", pf.from).put("name", pf.name).put("savedPath", saved.optString("label", "")).put("at", System.currentTimeMillis()));
        } catch (Exception ignored) { }
    }

    static String peerKey(Context context, JSONObject cfg, String peerId) {
        JSONObject peers = cfg.optJSONObject("peers");
        JSONObject peer = peers != null ? peers.optJSONObject(peerId) : null;
        String key = peer != null ? peer.optString("publicKey", "") : "";
        SharedPreferences pins = context.getSharedPreferences(PEER_PINS_PREF, Context.MODE_PRIVATE);
        return key.equals(pins.getString(peerId, "")) ? key : "";
    }

    static JSONObject sealPayload(Context context, JSONObject cfg, String to, JSONObject payload, long ttlMs) throws Exception {
        String peerPub = peerKey(context, cfg, to);
        if (peerPub.isEmpty()) throw new IllegalStateException("Unverified peer");
        String routeId = UUID.randomUUID().toString();
        String from = cfg.getString("device");
        long expires = System.currentTimeMillis() + ttlMs;
        byte[] aad = LinkNativeCrypto.eventContext(routeId, from, to, expires);
        byte[] aes = derivePeerAesKey(context, cfg, to, peerPub);
        String[] sealed = LinkNativeCrypto.seal(aes, aad, payload.toString().getBytes(StandardCharsets.UTF_8));
        return new JSONObject().put("v", 1).put("id", routeId).put("from", from).put("to", to).put("expires", expires)
            .put("iv", sealed[0]).put("body", sealed[1]);
    }

    static void sendEnvelope(JSONObject cfg, JSONObject envelope) throws Exception {
        callHub(cfg, new JSONObject().put("v", 1).put("operation", "send").put("envelope", envelope), 12_000);
    }

    private static void sendEncrypted(Context context, JSONObject cfg, String to, JSONObject payload, long ttlMs) throws Exception {
        sendEnvelope(cfg, sealPayload(context, cfg, to, payload, ttlMs));
    }

    private static String callHub(JSONObject cfg, JSONObject body, int readTimeoutMs) throws Exception {
        return callHubRaw(cfg.getString("url"), cfg.getString("token"), body.toString(), readTimeoutMs);
    }

    private static String callHubRaw(String baseUrl, String token, String jsonBody, int readTimeoutMs) throws Exception {
        String endpoint = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) + "/v1/link" : baseUrl + "/v1/link";
        HttpsURLConnection conn = (HttpsURLConnection) new URL(endpoint).openConnection();
        conn.setConnectTimeout(10_000);
        conn.setReadTimeout(readTimeoutMs);
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Authorization", "Bearer " + token);
        conn.setRequestProperty("Content-Type", "application/json");
        try {
            try (OutputStream out = conn.getOutputStream()) { out.write(jsonBody.getBytes(StandardCharsets.UTF_8)); }
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) throw new IllegalStateException("hub http " + conn.getResponseCode());
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (buf.size() + n > 4 * 1024 * 1024) throw new IllegalStateException("hub response too large");
                    buf.write(chunk, 0, n);
                }
            }
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            conn.disconnect();
        }
    }

    private static void updatePeersFromResponse(Context context, JSONObject cfg, JSONArray peersArr) {
        if (peersArr == null || peersArr.length() > 80) return;
        try {
            String space = cfg.getString("space");
            String groupKey = cfg.getString("key");
            JSONObject before = cfg.optJSONObject("peers");
            JSONObject peerMap = new JSONObject();
            SharedPreferences pins = context.getSharedPreferences(PEER_PINS_PREF, Context.MODE_PRIVATE);
            for (int i = 0; i < peersArr.length(); i++) {
                JSONObject item = peersArr.optJSONObject(i);
                if (item == null || item.isNull("signed")) continue;
                String id = item.optString("id", "");
                if (!id.matches("[a-f0-9-]{36}") || peerMap.has(id)) continue;
                JSONObject signed = item.optJSONObject("signed");
                JSONObject value = signed != null ? signed.optJSONObject("value") : null;
                String mac = signed != null ? signed.optString("mac", "") : "";
                if (value == null || mac.isEmpty() || !id.equals(value.optString("device")) || !space.equals(value.optString("space"))) continue;
                if (!verifiedIdentity(groupKey, id, space, value, mac)) continue;
                String pub = value.optString("publicKey", "");
                String pinned = pins.getString(id, null);
                if (pinned != null && !pinned.equals(pub)) continue;
                if (pub.isEmpty() || (pinned == null && !pins.edit().putString(id, pub).commit())) continue;
                peerMap.put(id, new JSONObject().put("name", value.optString("name", "")).put("publicKey", pub).put("platform", value.optString("platform", "")));
            }
            if (before == null || !before.toString().equals(peerMap.toString())) {
                synchronized (CONFIG_LOCK) {
                    if (!sameConfig(readConfig(context), cfg)) return;
                    cfg.put("peers", peerMap);
                    SecretStore.saveRaw(context, SecretStore.LINK_CFG, cfg.toString(), null);
                }
            }
        } catch (Exception unavailable) {
            android.util.Log.w("YiyuLink", "Could not update peer trust");
        }
    }

    private static boolean verifiedIdentity(String groupKey, String id, String space, JSONObject value, String mac) {
        JSONArray actions = value.optJSONArray("actions");
        String name = value.optString("name");
        String platform = value.optString("platform");
        String pub = value.optString("publicKey");
        if (value.optInt("v") != 1 || value.length() != 7 || actions == null || actions.length() > 8 || name.isEmpty()
                || name.length() > 60 || !pub.matches("[A-Za-z0-9+/]{87}=") || !platform.matches("windows|android|preview")) return false;
        String[] list = new String[actions.length()];
        for (int index = 0; index < actions.length(); index++) {
            list[index] = actions.optString(index);
            if (!list[index].matches("open_app|open_url|assist|request_file|find_file|browser_query|notify_reply|open_file")) return false;
        }
        String identity = LinkNativeCrypto.buildIdentityJson(space, id, pub, name, platform, list);
        return LinkNativeCrypto.verifyConfigHmac(groupKey, "device-link-identity", identity, mac);
    }

    private static void postIncomingNotification(Context context, String title, String body, String contentUri) {
        try {
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            if (nm == null) return;
            nm.createNotificationChannel(new NotificationChannel(CHANNEL_INCOMING, "一隅跨端收件", NotificationManager.IMPORTANCE_DEFAULT));
            Intent clickIntent;
            if (contentUri != null && !contentUri.isEmpty()) {
                Uri uri = Uri.parse(contentUri);
                String mime = context.getContentResolver().getType(uri);
                clickIntent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime == null || mime.isEmpty() ? "*/*" : mime).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } else {
                clickIntent = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            }
            PendingIntent pi = PendingIntent.getActivity(context, (int) (System.currentTimeMillis() & 0xffff), clickIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            nm.notify((int) (System.currentTimeMillis() & 0x7fffffff), new Notification.Builder(context, CHANNEL_INCOMING)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build());
        } catch (Exception ignored) { }
    }

    private static void recordBgEvent(Context context, JSONObject event) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(BG_EVENTS_PREF, Context.MODE_PRIVATE);
            JSONArray arr = new JSONArray(prefs.getString("items", "[]"));
            arr.put(event);
            while (arr.length() > 30) arr.remove(0);
            prefs.edit().putString("items", arr.toString()).apply();
        } catch (Exception ignored) { }
    }

    static String drainBgEvents(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(BG_EVENTS_PREF, Context.MODE_PRIVATE);
        String val = prefs.getString("items", "[]");
        prefs.edit().remove("items").apply();
        return val;
    }
}
