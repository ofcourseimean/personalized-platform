package com.yiyu.mobile;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

public final class NotificationDispatchCheck {
    public static void main(String[] args) {
        ArrayDeque<Runnable> workers = new ArrayDeque<>();
        NotificationDispatch queue = new NotificationDispatch(workers::add);
        List<String> result = new ArrayList<>();
        queue.submit("a", () -> result.add("a1"));
        queue.submit("a", () -> result.add("a2"));
        queue.submit("b", () -> result.add("b1"));
        if (workers.size() != 2) throw new AssertionError("Only different conversations may overlap");
        workers.removeLast().run();
        workers.removeFirst().run();
        workers.removeFirst().run();
        if (!result.equals(List.of("b1", "a1", "a2"))) throw new AssertionError(result);
        queue.submit("a", () -> { throw new IllegalStateException("simulated"); });
        queue.submit("a", () -> result.add("recovered"));
        try { workers.removeFirst().run(); } catch (IllegalStateException expected) { }
        workers.removeFirst().run();
        if (!result.get(3).equals("recovered") || !workers.isEmpty()) throw new AssertionError(result);
        queue.submitTarget("qq", "other", () -> result.add("other"));
        queue.submitTarget("qq", "pc", () -> result.add("pc1"));
        queue.submitTarget("qq", "pc", () -> result.add("pc2"));
        if (workers.size() != 2) throw new AssertionError("same target must serialize");
        workers.removeLast().run();
        workers.removeLast().run();
        workers.removeFirst().run();
        if (!result.subList(4, 7).equals(List.of("pc1", "pc2", "other"))) throw new AssertionError(result);
        NotificationTiming metrics = NotificationTiming.sample(1234, 1244, 20, 44, 56, true);
        if (metrics.listenerMs() != 10 || metrics.prepareMs() != 24 || metrics.requestMs() != 12 || !metrics.stored())
            throw new AssertionError("timing stages");
        if (NotificationTiming.sample(5000, 1244, 20, 44, 56, false).listenerMs() != -1)
            throw new AssertionError("clock correction");
        System.out.println("Concurrent targets, FIFO, failure recovery and timing passed");
    }
}
