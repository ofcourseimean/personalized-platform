package com.yiyu.mobile;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** Main-thread handoff. Only the current launch or its replacement tap can consume a task. */
final class PhoneLaunchGate<T> {
    record Ticket<T>(String key, String nonce, long deadline, T value) {}
    private final Map<String, Ticket<T>> pending = new HashMap<>();

    Ticket<T> issue(String key, T value, long deadline) {
        if (pending.containsKey(key)) return null;
        Ticket<T> ticket = new Ticket<>(key, UUID.randomUUID().toString(), deadline, value);
        pending.put(key, ticket);
        return ticket;
    }

    Ticket<T> replace(Ticket<T> attempt, long deadline) {
        if (!pending.remove(attempt.key(), attempt)) return null;
        return issue(attempt.key(), attempt.value(), deadline);
    }

    Ticket<T> consume(String key, String nonce, long now) {
        Ticket<T> ticket = pending.get(key);
        if (ticket == null || !ticket.nonce().equals(nonce) || now >= ticket.deadline()) return null;
        pending.remove(key);
        return ticket;
    }

    boolean remove(Ticket<T> expected) { return pending.remove(expected.key(), expected); }
    Ticket<T> cancel(String key) { return pending.remove(key); }
    String[] keys() { return pending.keySet().toArray(new String[0]); }
}
