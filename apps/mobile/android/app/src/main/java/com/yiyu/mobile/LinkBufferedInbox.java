package com.yiyu.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Preserves intact encrypted envelopes for the foreground WebView's independent poller. */
final class LinkBufferedInbox {
    private LinkBufferedInbox() {}

    private static SharedPreferences inbox(Context context, JSONObject config) {
        return context.getSharedPreferences("yiyu_link_buffer_" + config.optString("space") + "_" + config.optString("device"), Context.MODE_PRIVATE);
    }

    static synchronized boolean retain(Context context, JSONObject config, JSONObject envelope) {
        SharedPreferences inbox = inbox(context, config);
        String id = envelope.optString("id");
        if (inbox.contains(id)) return true;
        int count = prune(inbox);
        return count < 500 && inbox.edit().putString(id, envelope.toString()).commit();
    }

    static synchronized String peek(Context context) {
        JSONObject config = LinkBackgroundClient.readConfig(context);
        if (config == null) return "[]";
        SharedPreferences inbox = inbox(context, config);
        prune(inbox);
        JSONArray events = new JSONArray();
        int size = 0;
        for (Object value : inbox.getAll().values()) {
            try {
                if (!(value instanceof String raw)) continue;
                // Leave room for normal Hub events in the same batch.
                if (events.length() >= 8 || size + raw.length() > 450_000) break;
                JSONObject envelope = new JSONObject(raw);
                if (LinkBackgroundClient.peerKey(context, config, envelope.optString("from")).isEmpty()) continue;
                events.put(envelope);
                size += raw.length();
            } catch (Exception malformed) { /* prune removes malformed records. */ }
        }
        return events.toString();
    }

    static synchronized boolean acknowledge(Context context, String ids) {
        JSONObject config = LinkBackgroundClient.readConfig(context);
        if (config == null || ids == null || ids.length() > 1_300) return false;
        try {
            JSONArray ack = new JSONArray(ids);
            if (ack.length() > 32) return false;
            SharedPreferences.Editor editor = inbox(context, config).edit();
            for (int index = 0; index < ack.length(); index++) {
                String id = ack.optString(index);
                if (!id.matches("[a-f0-9-]{36}")) return false;
                editor.remove(id);
            }
            return editor.commit();
        } catch (Exception malformed) { return false; }
    }

    private static int prune(SharedPreferences inbox) {
        Map<String, ?> rows = inbox.getAll();
        int count = rows.size();
        SharedPreferences.Editor editor = inbox.edit();
        long now = System.currentTimeMillis();
        for (Map.Entry<String, ?> row : rows.entrySet()) {
            try {
                if (row.getValue() instanceof String raw && new JSONObject(raw).optLong("expires") > now) continue;
            } catch (Exception malformed) { /* Remove below. */ }
            editor.remove(row.getKey());
            count--;
        }
        if (count != rows.size()) editor.apply();
        return count;
    }
}
