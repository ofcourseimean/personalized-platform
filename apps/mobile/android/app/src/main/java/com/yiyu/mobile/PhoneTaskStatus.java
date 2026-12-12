package com.yiyu.mobile;

import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONObject;

final class PhoneTaskStatus {
    interface Listener { void changed(JSONObject status); }
    private static final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private static volatile JSONObject status = new JSONObject();
    private static final java.util.Map<String, JSONObject> receipts = new java.util.LinkedHashMap<>();
    private PhoneTaskStatus() {}
    static void add(Listener listener) { listeners.add(listener); }
    static void remove(Listener listener) { listeners.remove(listener); }
    static JSONObject snapshot() { return status; }
    static synchronized String receipt(String turn) {
        JSONObject value = receipts.get(turn);
        return value == null ? "{}" : value.toString();
    }
    static synchronized void record(String turn, String phase, String text) {
        if (turn == null || !turn.matches("[a-f0-9-]{36}")) return;
        try {
            receipts.put(turn, new JSONObject().put("phase", phase).put("text", text));
            if (receipts.size() > 12) receipts.remove(receipts.keySet().iterator().next());
        } catch (org.json.JSONException ignored) { }
    }
    static void publish(String phase, String text) {
        JSONObject value = new JSONObject();
        try { value.put("phase", phase).put("text", text); } catch (org.json.JSONException ignored) { return; }
        status = value;
        for (Listener listener : listeners) listener.changed(value);
    }
}
