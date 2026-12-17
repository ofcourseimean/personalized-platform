package com.yiyu.mobile;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Locale;

/** Only inspect direct children of an already pinned downloads directory. */
final class DownloadSelection {
    static final long LIMIT = 64L * 1024 * 1024;
    record Item(String name, long size, long modified) {}

    static boolean allowed(String name) {
        return name != null && !name.isEmpty() && !name.startsWith(".") && !name.endsWith(".")
            && name.equals(name.trim()) && !name.matches("(?s).*[\\\\/:\\p{Cc}\\p{Cf}].*")
            && !name.toLowerCase(Locale.ROOT).matches(".*\\.(part|partial|tmp|temp|download|crdownload|opdownload|td|aria2|bc!|xltd)$");
    }

    static Item find(File root, String exact) throws IOException {
        if (exact == null || (!exact.isEmpty() && (!allowed(exact) || exact.contains("..")))) return null;
        String[] names = root.list();
        if (names == null) return null;
        Item best = null;
        boolean tie = false;
        for (String name : names) {
            if ((!exact.isEmpty() && !exact.equals(name)) || !allowed(name)) continue;
            File file = new File(root, name);
            BasicFileAttributes attrs = Files.readAttributes(file.toPath(), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            if (!attrs.isRegularFile() || attrs.size() <= 0 || attrs.lastModifiedTime().toMillis() <= 0) continue;
            if (Files.exists(new File(root, name + ".aria2").toPath(), LinkOption.NOFOLLOW_LINKS)) continue;
            long modified = attrs.lastModifiedTime().toMillis();
            if (best == null || modified > best.modified()) {
                best = new Item(name, attrs.size(), modified);
                tie = false;
            } else if (modified == best.modified()) tie = true;
        }
        return tie ? null : best;
    }
}
