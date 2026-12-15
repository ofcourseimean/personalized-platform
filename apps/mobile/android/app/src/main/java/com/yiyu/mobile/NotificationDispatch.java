package com.yiyu.mobile;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

// One sender per conversation. An unresponsive request must not hold up other chats.
final class NotificationDispatch {
    private final Map<String, ArrayDeque<Runnable>> pending = new HashMap<>();
    private final Executor workers;

    NotificationDispatch() {
        ThreadPoolExecutor pool = new ThreadPoolExecutor(3, 3, 30, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(), task -> new Thread(task, "yiyu-mirror"));
        pool.allowCoreThreadTimeOut(true);
        workers = pool;
    }

    NotificationDispatch(Executor executor) {
        workers = executor;
    }

    void submitTarget(String conversation, String peer, Runnable send) {
        submit(peer + "\n" + conversation, send);
    }

    synchronized void submit(String conversation, Runnable send) {
        ArrayDeque<Runnable> queue = pending.computeIfAbsent(conversation, ignored -> new ArrayDeque<>());
        queue.addLast(send);
        if (queue.size() == 1) schedule(conversation, queue, send);
    }

    private void schedule(String conversation, ArrayDeque<Runnable> queue, Runnable send) {
        workers.execute(() -> {
            try {
                send.run();
            } finally {
                synchronized (NotificationDispatch.this) {
                    queue.removeFirst();
                    if (queue.isEmpty()) pending.remove(conversation);
                    else schedule(conversation, queue, queue.getFirst());
                }
            }
        });
    }
}
