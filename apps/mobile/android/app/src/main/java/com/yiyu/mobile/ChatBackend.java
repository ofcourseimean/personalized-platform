package com.yiyu.mobile;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

final class ChatBackend {
    static void saveKey(Context context, String key) throws Exception {
        SecretStore.save(context, SecretStore.MODEL, key);
    }
    static String reply(Context context, String prompt) throws Exception {
        return reply(context, prompt, false);
    }
    static String reply(Context context, String prompt, boolean idea) throws Exception {
        return reply(context, prompt, idea, false);
    }
    static String reply(Context context, String prompt, boolean idea, boolean contextChat) throws Exception {
        if (prompt.trim().isEmpty() || prompt.length() > (idea || contextChat ? 20000 : 3000)) throw new Exception("invalid prompt");
        JSONArray messages = new JSONArray().put(new JSONObject().put("role", "system").put("content", idea ? "你是一隅想法工坊的思考伙伴。只处理用户本份想法，遵循给出的JSON结构；没有任何工具，不读取其他资料，不声称执行操作。" : "你是一隅的手机伙伴小鱼。温和简洁地回应，结合本会话上下文。你没有访问电脑、浏览器或手机资料的工具；不要编造已经执行的操作。"));
        if (contextChat) {
            JSONArray history = new JSONArray(prompt);
            if (history.length() < 1 || history.length() > 9) throw new Exception("invalid history");
            for (int index = 0; index < history.length(); index++) {
                JSONObject item = history.getJSONObject(index);
                String role = item.getString("role"), text = item.getString("content");
                if (!("user".equals(role) || "assistant".equals(role)) || text.trim().isEmpty() || text.length() > 12000) throw new Exception("invalid message");
                messages.put(new JSONObject().put("role", role).put("content", text));
            }
            if (!"user".equals(history.getJSONObject(history.length() - 1).getString("role"))) throw new Exception("invalid last role");
        } else messages.put(new JSONObject().put("role", "user").put("content", prompt));
        return complete(context, messages, idea ? 2400 : 1000, null);
    }

    static String planDeviceLink(Context context, String requestJson) throws Exception {
        if (requestJson == null || requestJson.trim().isEmpty() || requestJson.length() > 16000) throw new Exception("invalid link plan request");
        JSONObject req = new JSONObject(requestJson);
        String prompt = req.optString("prompt", "").trim();
        if (prompt.isEmpty() || prompt.length() > 2000) throw new Exception("invalid prompt");
        JSONArray peers = req.optJSONArray("peers");
        JSONArray notifications = req.optJSONArray("notifications");
        String system = "你是一隅的跨端意图路由器，只输出严格 JSON，不要输出多余文字。\n"
            + "已知其他配对设备: " + (peers != null ? peers.toString() : "[]") + "\n"
            + "近期同步通知条数: " + (notifications != null ? notifications.length() : 0) + "\n"
            + "判断用户这句话是否需要跨端联动：\n"
            + "1) 普通对话/本机日常提问 -> {\"mode\":\"none\"}\n"
            + "2) 查看/总结微信或QQ或通知消息 -> {\"mode\":\"notifications\",\"app\":\"微信或QQ或空\",\"query\":\"关键词或空\"}\n"
            + "3) 让某台配对设备干活 -> {\"mode\":\"device_run\",\"device\":\"目标设备名\",\"action\":\"find_file|open_app|open_url|browser_query|assist\",\"goal\":\"具体文件/应用/网址或完整任务描述\"}。\n"
            + "其中：找文件/发我某个文件用 find_file；打开某个软件用 open_app；打开网址用 open_url；去某网页查东西或下附件用 browser_query；需要在对方软件里多步点选、发消息、整理操作用 assist。密码/支付/删除类一律拒绝返回 {\"mode\":\"none\"}。";
        JSONArray messages = new JSONArray()
            .put(new JSONObject().put("role", "system").put("content", system))
            .put(new JSONObject().put("role", "user").put("content", prompt));
        Request jsonMode = new Request();
        return complete(context, messages, 400, jsonMode);
    }

    static final class Request {
        private HttpsURLConnection connection;
        private boolean closed;
        synchronized void attach(HttpsURLConnection value) throws java.io.IOException {
            if (closed) { value.disconnect(); throw new java.io.IOException("request cancelled"); }
            connection = value;
        }
        synchronized void cancel() { closed = true; if (connection != null) connection.disconnect(); connection = null; }
    }

    static String complete(Context context, JSONArray messages, int tokens, Request task) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL("https://api.deepseek.com/chat/completions").openConnection();
        if (task != null) task.attach(connection);
        connection.setConnectTimeout(15000); connection.setReadTimeout(30000); connection.setInstanceFollowRedirects(false);
        connection.setRequestMethod("POST"); connection.setDoOutput(true);
        connection.setRequestProperty("Authorization", "Bearer " + SecretStore.read(context, SecretStore.MODEL));
        connection.setRequestProperty("Content-Type", "application/json");
        try {
            JSONObject payload = new JSONObject().put("model", ConfigHandoff.setting(context, "model", "model", "deepseek-chat")).put("stream", false).put("max_tokens", tokens).put("messages", messages);
            if (task != null) payload.put("response_format", new JSONObject().put("type", "json_object"));
            byte[] request = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (java.io.OutputStream out = connection.getOutputStream()) { out.write(request); }
            if (connection.getResponseCode() != 200) throw new Exception("provider unavailable");
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (InputStream input = connection.getInputStream()) {
                byte[] chunk = new byte[4096]; int count;
                while ((count = input.read(chunk)) != -1) { if (buffer.size() + count > 200000) throw new Exception("response too large"); buffer.write(chunk, 0, count); }
            }
            return new JSONObject(buffer.toString("UTF-8")).getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content");
        } finally { connection.disconnect(); }
    }
}
