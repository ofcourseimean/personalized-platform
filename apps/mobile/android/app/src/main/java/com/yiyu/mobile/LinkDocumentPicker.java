package com.yiyu.mobile;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import java.util.Locale;

/** One user-selected file or one immediate child of a directory granted for this request only. */
final class LinkDocumentPicker {
    static final String LATEST = "application/x-yiyu-latest-document";
    static final String SINGLE = "application/x-yiyu-single-document";

    static Intent intent(boolean folder) {
        Intent intent = new Intent(folder ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
        // Android 11+ forbids granting Download as a tree even with all-files access.
        if (!folder) intent.setType("*/*").addCategory(Intent.CATEGORY_OPENABLE)
            .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(
                "com.android.externalstorage.documents", "primary:Download"));
        return intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    static Uri latest(ContentResolver resolver, Uri tree) {
        if (tree == null || !"content".equals(tree.getScheme()) || !DocumentsContract.isTreeUri(tree)) return null;
        String root = DocumentsContract.getTreeDocumentId(tree);
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, root);
        String[] fields = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS};
        String best = null;
        long newest = 0;
        boolean tie = false;
        try (Cursor rows = resolver.query(children, fields, null, null, null)) {
            if (rows == null) return null;
            while (rows.moveToNext()) {
                String name = rows.getString(1);
                if (name == null || name.startsWith(".") || Document.MIME_TYPE_DIR.equals(rows.getString(2))
                    || name.toLowerCase(Locale.ROOT).matches(".*\\.(crdownload|part|partial|download|tmp|temp)$")
                    || (rows.getInt(5) & Document.FLAG_PARTIAL) != 0) continue;
                if (rows.isNull(3) || rows.isNull(4) || rows.getLong(4) <= 0) continue;
                if (rows.getLong(3) <= 0) continue;
                long modified = rows.getLong(4);
                if (modified > newest) {
                    newest = modified;
                    best = rows.getString(0);
                    tie = false;
                } else if (modified == newest) tie = true;
            }
            android.os.Bundle extras = rows.getExtras();
            if (extras != null && extras.getBoolean(DocumentsContract.EXTRA_LOADING, false)) return null;
        }
        return best == null || tie ? null : DocumentsContract.buildDocumentUriUsingTree(tree, best);
    }
}
