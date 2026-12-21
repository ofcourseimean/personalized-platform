package com.yiyu.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/** Only identifiers cross the WebView boundary. Each request binds its URL and key together. */
enum ChatService {
    DEEPSEEK("deepseek", "DeepSeek", SecretStore.MODEL, "https://api.deepseek.com/chat/completions"),
    OPENAI("openai", "OpenAI", "yiyu-mobile-openai-v1", "https://api.openai.com/v1/chat/completions");

    final String id, label, alias, endpoint;
    ChatService(String id, String label, String alias, String endpoint) {
        this.id = id;
        this.label = label;
        this.alias = alias;
        this.endpoint = endpoint;
    }
    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("chat-service-v1", Context.MODE_PRIVATE);
    }
    static ChatService parse(String id) {
        for (ChatService service : values()) if (service.id.equals(id)) return service;
        throw new IllegalArgumentException("invalid service");
    }
    static ChatService current(Context context) {
        return parse(prefs(context).getString("active", DEEPSEEK.id));
    }
    String model(Context context) {
        return this == OPENAI ? prefs(context).getString("openai-model", "gpt-5.4-mini")
            : ConfigHandoff.setting(context, "model", "model", "deepseek-flash");
    }
    boolean ready(Context context) {
        return SecretStore.exists(context, alias);
    }
    static String status(Context context) {
        try {
            JSONObject result = new JSONObject().put("active", current(context).id);
            for (ChatService service : values()) {
                result.put(service.id, new JSONObject().put("model", service.model(context)).put("saved", service.ready(context)));
            }
            return result.toString();
        } catch (Exception error) { return "{}"; }
    }
    boolean update(Context context, String model, String key, boolean clear) throws Exception {
        PhoneTaskService service = PhoneTaskService.get();
        if (service != null && service.active()) return false;
        if (clear) {
            SecretStore.save(context, alias, "");
            return true;
        }
        if (this == OPENAI && !model.matches("[a-zA-Z0-9._:-]{1,160}")) return false;
        if (!key.isEmpty()) SecretStore.save(context, alias, key);
        else if (!ready(context)) return false;
        SharedPreferences.Editor edit = prefs(context).edit().putString("active", id);
        if (this == OPENAI) edit.putString("openai-model", model);
        return edit.commit();
    }
}
