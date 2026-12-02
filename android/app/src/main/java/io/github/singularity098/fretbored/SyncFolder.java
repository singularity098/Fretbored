package io.github.singularity098.fretbored;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * The settings file in a folder the user picks (Storage Access Framework), for syncing with the
 * desktop app through Syncthing or similar: settings.json.gz, the same gzip-compressed Backup
 * export as ~/.config/fretbored/settings.json.gz on Linux. Newest save wins. Without a folder the
 * settings live only in the WebView's localStorage.
 */
class SyncFolder {
    static final String FILE = "settings.json.gz";

    private final Context ctx;
    private final SharedPreferences prefs;
    private long knownMtime = -1; // last-modified of the file when we last read or wrote it

    SyncFolder(Context ctx, SharedPreferences prefs) {
        this.ctx = ctx;
        this.prefs = prefs;
    }

    private Uri tree() {
        String s = prefs.getString("folder", null);
        return s == null ? null : Uri.parse(s);
    }

    synchronized void choose(Uri tree) {
        ctx.getContentResolver().takePersistableUriPermission(tree,
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        Uri old = tree();
        if (old != null && !old.equals(tree)) release(old);
        prefs.edit().putString("folder", tree.toString()).apply();
        knownMtime = -1;
    }

    synchronized void forget() {
        Uri t = tree();
        if (t != null) release(t);
        prefs.edit().remove("folder").apply();
        knownMtime = -1;
    }

    private void release(Uri t) {
        try {
            ctx.getContentResolver().releasePersistableUriPermission(t,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (RuntimeException e) {
            /* already gone */
        }
    }

    /** A readable name for the folder ("Documents/Fretbored"), or null when none is chosen. */
    String name() {
        Uri t = tree();
        if (t == null) return null;
        String id = DocumentsContract.getTreeDocumentId(t); // e.g. "primary:Documents/Fretbored"
        int colon = id.indexOf(':');
        String path = colon >= 0 ? id.substring(colon + 1) : id;
        return path.isEmpty() ? "(storage root)" : path;
    }

    /** [document uri, last modified] of settings.json.gz in the folder, or null. */
    private Object[] find(Uri t) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getTreeDocumentId(t));
        String[] cols = {DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED};
        try (Cursor c = ctx.getContentResolver().query(children, cols, null, null, null)) {
            while (c != null && c.moveToNext()) {
                if (FILE.equals(c.getString(1))) {
                    return new Object[]{DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0)), c.isNull(2) ? 0L : c.getLong(2)};
                }
            }
        }
        return null;
    }

    /** The file's JSON text, or null (no folder, no file, unreadable). */
    synchronized String read() {
        Uri t = tree();
        if (t == null) return null;
        try {
            Object[] f = find(t);
            if (f == null) return null;
            try (InputStream in = new GZIPInputStream(ctx.getContentResolver().openInputStream((Uri) f[0]))) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] b = new byte[16384];
                for (int n; (n = in.read(b)) > 0; ) buf.write(b, 0, n);
                knownMtime = (Long) f[1];
                return buf.toString("UTF-8");
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** The file's text if it changed since we last read or wrote it, else null. */
    synchronized String readIfChanged() {
        Uri t = tree();
        if (t == null) return null;
        try {
            Object[] f = find(t);
            if (f == null || (Long) f[1] == knownMtime) return null;
        } catch (Exception e) {
            return null;
        }
        return read();
    }

    /** Writes the settings; false if a folder is set but can't be written. */
    synchronized boolean write(String text) {
        Uri t = tree();
        if (t == null) return true;
        try {
            Object[] f = find(t);
            Uri doc = f != null ? (Uri) f[0] : DocumentsContract.createDocument(ctx.getContentResolver(),
                    DocumentsContract.buildDocumentUriUsingTree(t, DocumentsContract.getTreeDocumentId(t)),
                    "application/octet-stream", FILE); // octet-stream: providers keep the name as given
            if (doc == null) return false;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (GZIPOutputStream gz = new GZIPOutputStream(buf)) {
                gz.write(text.getBytes(StandardCharsets.UTF_8));
            }
            try (OutputStream out = ctx.getContentResolver().openOutputStream(doc, "wt")) {
                out.write(buf.toByteArray());
            }
            Object[] after = find(t);
            knownMtime = after != null ? (Long) after[1] : -1;
            return true;
        } catch (Exception e) {
            return false;
        }
    }
}
