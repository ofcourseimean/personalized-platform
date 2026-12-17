package com.yiyu.mobile;

import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.regex.Pattern;

/** Only inspect direct children of an already pinned downloads directory. */
final class DownloadSelection {
    static final long LIMIT = 64L * 1024 * 1024;
    private static final Pattern UNSAFE = Pattern.compile("[\\\\/:\\p{Cc}\\p{Cf}]");
    private static final Pattern PARTIAL = Pattern.compile(
        "\\.(part|partial|tmp|temp|download|crdownload|opdownload|td|aria2|bc!|xltd)$", Pattern.CASE_INSENSITIVE);
    record Item(String name, long size, long modified) {}
    record Result(Item item, boolean tied) {}
    interface Inspect { Item regular(File file) throws Exception; }

    static boolean allowed(String name) {
        return name != null && !name.isEmpty() && !name.startsWith(".") && !name.endsWith(".")
            && name.equals(name.trim()) && !UNSAFE.matcher(name).find() && !PARTIAL.matcher(name).find();
    }

    static Result find(File root, String exact, Inspect inspect) throws Exception {
        if (exact == null || (!exact.isEmpty() && (!allowed(exact) || exact.contains("..")))) return new Result(null, false);
        String[] names = root.list();
        if (names == null) throw new IOException("Cannot list Download");
        var entries = new HashSet<>(Arrays.asList(names));
        Item best = null;
        boolean tie = false;
        for (String name : names) {
            if ((!exact.isEmpty() && !exact.equals(name)) || !allowed(name) || entries.contains(name + ".aria2")) continue;
            Item item = inspect.regular(new File(root, name));
            if (item == null || item.size() <= 0 || item.modified() <= 0) continue;
            if (best == null || item.modified() > best.modified()) {
                best = item;
                tie = false;
            } else if (item.modified() == best.modified()) tie = true;
        }
        return new Result(tie ? null : best, tie);
    }
}
