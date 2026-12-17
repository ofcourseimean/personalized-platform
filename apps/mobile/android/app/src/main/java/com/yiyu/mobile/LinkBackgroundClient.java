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
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** Native encrypted transport for background long-poll, notification mirroring, and WebView key sharing. */
final class LinkBackgroundClient {
    private static final long REPLY_TTL = 600_000L;
    static final String CHANNEL_INCOMING = "yiyu-link-incoming";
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
                    if (previous != null) PhoneAppLaunch.cancelAll();
                    LinkKeepAliveService.visibilityChanged();
                }
            }
            LinkRemoteTasks.flushSoon(context);
            LinkReceivedFiles.schedule(context, 0);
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
            try {
                SecretStore.saveRaw(context, SecretStore.LINK_CFG, "", null);
                PhoneAppLaunch.cancelAll();
                return true;
            }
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

    static JSONObject currentPeerConfig(Context context, JSONObject expected, String peerId) {
        JSONObject current = readConfig(context);
        if (!sameConfig(current, expected)) return null;
        String key = peerKey(context, current, peerId);
        return !key.isEmpty() && key.equals(peerKey(context, expected, peerId)) ? current : null;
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
        if (Thread.currentThread().isInterrupted() || !LinkKeepAliveService.isEnabled(context)
                || !sameConfig(readConfig(context), cfg)) throw new InterruptedException("link changed");
        if (!cfg.getString("space").equals(resp.optString("space"))) throw new IllegalStateException("unexpected hub space");
        // An outstanding long poll can finish after the WebView resumed. Leave its events unacked.
        if (MainActivity.foreground) return;
        updatePeersFromResponse(context, cfg, resp.optJSONArray("peers"));

        LinkRemoteTasks.flushSoon(context);
        LinkReceivedFiles.schedule(context, 0);
        JSONArray events = resp.optJSONArray("events");
        if (events == null || events.length() == 0) return;
        JSONArray acks = new JSONArray();
        String myId = cfg.getString("device");
        for (int i = 0; i < events.length(); i++) {
            if (MainActivity.foreground || Thread.currentThread().isInterrupted() || !LinkKeepAliveService.isEnabled(context)) break;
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
            JSONObject payload = openPayload(context, cfg, env);
            if (payload == null) return false;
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
                try { LinkFileOffer.parse(env, payload); }
                catch (Exception malformed) { return true; }
                return LinkBufferedInbox.retain(context, cfg, env) && LinkFileInbox.retain(context, cfg, env);
            } else if ("file_status".equals(type) && "cancelled".equals(payload.optString("state"))) {
                return LinkFileInbox.cancel(context, cfg, payload.optString("file"), from, expires)
                    && LinkBufferedInbox.retain(context, cfg, env);
            } else if ("task".equals(type)) {
                if (currentPeerConfig(context, cfg, from) == null) return false;
                String action = payload.optString("action");
                if ("request_file".equals(action)) {
                    if (!LinkBufferedInbox.retain(context, cfg, env)) return false;
                    if (!MainActivity.foreground) {
                        postIncomingNotification(context, "收到跨端文件请求", "点开一隅，核对文件并确认回传。", null, true);
                    }
                    return true;
                }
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

    static JSONObject openPayload(Context context, JSONObject cfg, JSONObject env) throws Exception {
        String from = env.getString("from"), to = cfg.getString("device");
        String peer = peerKey(context, cfg, from);
        if (peer.isEmpty() || !to.equals(env.optString("to"))) return null;
        byte[] aad = LinkNativeCrypto.eventContext(env.getString("id"), from, to, env.getLong("expires"));
        byte[] data = LinkNativeCrypto.open(derivePeerAesKey(context, cfg, from, peer), aad, env.getString("iv"), env.getString("body"));
        return new JSONObject(new String(data, StandardCharsets.UTF_8));
    }

    static boolean fileConfigActive(Context context, JSONObject expected, LinkFileOffer offer) {
        JSONObject current = readConfig(context);
        if (!sameConfig(current, expected) || !offer.to().equals(current.optString("device"))) return false;
        String key = peerKey(context, current, offer.from());
        return !key.isEmpty() && key.equals(peerKey(context, expected, offer.from()));
    }

    static JSONObject fileCall(JSONObject cfg, String operation, String id, int index) throws Exception {
        JSONObject body = new JSONObject().put("v", 1).put("operation", operation).put("file", id);
        if (index >= 0) body.put("index", index);
        return new JSONObject(callHub(cfg, body, 12_000));
    }

    static byte[] openFilePart(Context context, JSONObject cfg, LinkFileOffer offer, int index, JSONObject part) throws Exception {
        String peer = peerKey(context, cfg, offer.from());
        byte[] aad = LinkNativeCrypto.partContext(offer.id(), offer.from(), offer.to(), offer.expires(), index);
        byte[] plain = LinkNativeCrypto.open(derivePeerAesKey(context, cfg, offer.from(), peer), aad, part.getString("iv"), part.getString("body"));
        if (plain.length != offer.partBytes(index)) throw new IllegalArgumentException("invalid part length");
        return plain;
    }

    static void fileSavedNotification(Context context, LinkFileOffer offer, String uri) {
        postIncomingNotification(context, "已自动保存跨端文件", offer.name(), uri.startsWith("content:") ? uri : null);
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
        JSONObject response = new JSONObject(callHub(cfg, new JSONObject().put("v", 1).put("operation", "send").put("envelope", envelope), 12_000));
        if (!response.optBoolean("stored")) throw new IllegalStateException("hub did not confirm receipt");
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
        postIncomingNotification(context, title, body, contentUri, false);
    }

    static NotificationManager incomingNotifications(Context context) {
        if (android.os.Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return null;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return null;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL_INCOMING, "一隅跨端收件", NotificationManager.IMPORTANCE_DEFAULT));
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL_INCOMING);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE ? manager : null;
    }

    private static void postIncomingNotification(Context context, String title, String body, String contentUri, boolean showDesk) {
        try {
            NotificationManager nm = incomingNotifications(context);
            if (nm == null) return;
            Intent clickIntent;
            if (contentUri != null && !contentUri.isEmpty()) {
                Uri uri = Uri.parse(contentUri);
                String mime = context.getContentResolver().getType(uri);
                clickIntent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime == null || mime.isEmpty() ? "*/*" : mime).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } else {
                clickIntent = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                if (showDesk) clickIntent.setAction(MainActivity.SHOW_LINK_DESK);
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
