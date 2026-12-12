package com.yiyu.mobile;

import org.json.JSONObject;

/** Authenticated file metadata from the device-link envelope, before downloading bytes. */
record LinkFileOffer(String id, String from, String to, long expires, String name, String mime, long size, String digest, String task) {
    static final int CHUNK = 256 * 1024;
    static final long LIMIT = 64L * 1024 * 1024;

    static boolean id(String value) { return value.matches("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"); }

    static LinkFileOffer parse(JSONObject route, JSONObject payload) throws Exception {
        String id = route.getString("id"), from = route.getString("from"), to = route.getString("to");
        String name = payload.getString("name"), mime = payload.getString("mime"), digest = payload.getString("digest"), task = payload.optString("task", "");
        Object rawSize = payload.get("size"), rawExpires = route.get("expires");
        if (!(rawSize instanceof Number) || !(rawExpires instanceof Number)) throw new IllegalArgumentException("invalid transfer lengths");
        long size = ((Number) rawSize).longValue(), expires = ((Number) rawExpires).longValue();
        if (route.getInt("v") != 1 || !id(id) || !id(from) || !id(to) || from.equals(to) || expires <= 0 || ((Number) rawExpires).doubleValue() != expires
                || !"file".equals(payload.getString("type")) || size < 0 || size > LIMIT || ((Number) rawSize).doubleValue() != size
                || name.isEmpty() || name.length() > 160 || !name.equals(name.trim()) || name.endsWith(".")
                || name.matches("(?is)^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\\.|$).*") || name.matches("(?s).*[\\\\/:*?\"<>|\\x00-\\x1f].*")
                || mime.length() > 120 || mime.contains("\0") || !digest.matches("[a-f0-9]{64}") || (!task.isEmpty() && !id(task))) {
            throw new IllegalArgumentException("invalid transfer metadata");
        }
        return new LinkFileOffer(id, from, to, expires, name, mime, size, digest, task);
    }

    int chunks() { return (int) ((size + CHUNK - 1) / CHUNK); }
    int partBytes(int index) { return (int) Math.min(CHUNK, size - (long) index * CHUNK); }

    JSONObject route() throws Exception { return new JSONObject().put("v", 1).put("id", id).put("from", from).put("to", to).put("expires", expires); }
    JSONObject payload() throws Exception {
        JSONObject payload = new JSONObject().put("type", "file").put("name", name).put("mime", mime).put("size", size).put("digest", digest);
        if (!task.isEmpty()) payload.put("task", task);
        return payload;
    }
}
