package com.yiyu.mobile;

import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONObject;

final class PhoneTaskStatus {
    interface Listener { void changed(JSONObject status); }
    private static final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private static volatile JSONObject status = new JSONObject();
    private PhoneTaskStatus() {}
    static void add(Listener listener) { listeners.add(listener); }
    static void remove(Listener listener) { listeners.remove(listener); }
    static JSONObject snapshot() { return status; }
    static void publish(String phase, String text) {
        JSONObject value = new JSONObject();
        try { value.put("phase", phase).put("text", text); } catch (org.json.JSONException ignored) { return; }
        status = value;
        for (Listener listener : listeners) listener.changed(value);
    }
}
