package com.yiyu.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Keeps authenticated offers available across the native poller's process lifetime. */
final class LinkFileInbox {
    private static final int MAX_PENDING = 500;
    private static final int CHECKS_PER_POLL = 4;
    private static int cursor;

    static synchronized boolean retain(Context context, JSONObject cfg, JSONObject env) {
        SharedPreferences queue = LinkReceivedFiles.store(context, cfg, "pending");
        String id = env.optString("id");
        if (!LinkFileOffer.id(id) || env.optInt("v") != 1 || !cfg.optString("device").equals(env.optString("to"))
                || !LinkFileOffer.id(env.optString("from")) || env.optLong("expires") <= System.currentTimeMillis()) return false;
        if (queue.contains(id)) return true;
        return queue.getAll().size() < MAX_PENDING && queue.edit().putString(id, env.toString()).commit();
    }

    static boolean retainFromForeground(Context context, String envelope) {
        if (envelope == null || envelope.length() > 4_096) return false;
        try {
            JSONObject cfg = LinkBackgroundClient.readConfig(context);
            return cfg != null && retain(context, cfg, new JSONObject(envelope));
        } catch (Exception malformed) { return false; }
    }

    static void poll(Context context, JSONObject cfg) {
        if (MainActivity.foreground || Thread.currentThread().isInterrupted()) return;
        SharedPreferences queue = LinkReceivedFiles.store(context, cfg, "pending");
        ArrayList<JSONObject> active = new ArrayList<>();
        long now = System.currentTimeMillis();
        queue.getAll().forEach((id, raw) -> {
            try {
                JSONObject env = new JSONObject((String) raw);
                if (env.getLong("expires") > now) { active.add(env); return; }
            } catch (Exception ignored) { }
            queue.edit().remove(id).apply();
        });
        active.sort(Comparator.comparing(env -> env.optString("id")));
        int count = Math.min(active.size(), CHECKS_PER_POLL);
        for (int step = 0; step < count; step++) {
            JSONObject env = active.get(Math.floorMod(cursor++, active.size()));
            if (MainActivity.foreground || Thread.currentThread().isInterrupted()) return;
            try {
                JSONObject payload = LinkBackgroundClient.openPayload(context, cfg, env);
                if (payload == null) continue;
                LinkFileOffer offer = LinkFileOffer.parse(env, payload);
                if (receive(context, cfg, offer)) queue.edit().remove(offer.id()).apply();
            } catch (Exception ignored) { /* No acknowledgement or completed state for incomplete local work. */ }
        }
    }

    private static boolean receive(Context context, JSONObject cfg, LinkFileOffer offer) throws Exception {
        if (LinkReceivedFiles.savedPath(context, cfg, offer) != null) {
            LinkReceivedFiles.schedule(context, 0);
            return true;
        }
        if (!allowed(context, cfg, offer)) return false;
        JSONObject state = LinkBackgroundClient.fileCall(cfg, "file_state", offer.id(), -1);
        if (state.getBoolean("closed")) return true;
        JSONArray available = state.getJSONArray("available");
        if (state.getInt("total") != offer.chunks() || available.length() != offer.chunks()) return false;
        Set<Integer> indexes = new HashSet<>();
        for (int i = 0; i < available.length(); i++) {
            int part = available.getInt(i);
            if (part < 0 || part >= offer.chunks() || !indexes.add(part)) return false;
        }
        File temp = File.createTempFile("yiyu-link-", ".bin", context.getCacheDir());
        try {
            try (FileOutputStream file = new FileOutputStream(temp)) {
                for (int index = 0; index < offer.chunks(); index++) {
                    if (!allowed(context, cfg, offer)) return false;
                    JSONObject part = LinkBackgroundClient.fileCall(cfg, "file_get", offer.id(), index).optJSONObject("part");
                    if (part == null) return false;
                    file.write(LinkBackgroundClient.openFilePart(context, cfg, offer, index, part));
                }
            }
            if (!allowed(context, cfg, offer) || LinkBackgroundClient.fileCall(cfg, "file_state", offer.id(), -1).getBoolean("closed")) return false;
            try (FileInputStream file = new FileInputStream(temp)) {
                String uri = LinkReceivedFiles.save(context, cfg, offer, file);
                LinkBackgroundClient.fileSavedNotification(context, offer, uri);
            }
            return true;
        } finally { temp.delete(); }
    }

    private static boolean allowed(Context context, JSONObject cfg, LinkFileOffer offer) {
        return !MainActivity.foreground && !Thread.currentThread().isInterrupted() && offer.expires() > System.currentTimeMillis()
            && LinkBackgroundClient.fileConfigActive(context, cfg, offer);
    }
}
