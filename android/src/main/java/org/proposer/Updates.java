package org.proposer;

import android.app.*;
import android.content.*;
import android.os.IBinder;
import org.json.*;
import java.util.*;
import java.util.concurrent.*;

public class Updates extends Service {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private SharedPreferences prefs;
    private NotificationManager manager;
    private String host;
    private int retry = 5;

    @Override public IBinder onBind(Intent intent) { return null; }

    private Notification notification(String channel, String message, String thread) {
        Intent open = new Intent(this, Main.class);
        if (thread != null) open.putExtra("thread", thread);
        boolean tasks = thread == null && channel.equals("updates");

        open.putExtra("tasks", tasks);
        PendingIntent tap = PendingIntent.getActivity(this, tasks ? 2 : thread == null ? 0 : 1, open,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, channel)
            .setContentTitle("Proposer").setContentText(message)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setOngoing(channel.equals("link"))
            .setAutoCancel(!channel.equals("link")).build();
    }

    private static final String GROUP = "org.proposer.INBOX";
    private static final int INBOX = 4;

    private PendingIntent inboxTap(String key, String ref, String choice) {
        // Extras do not distinguish PendingIntents. Keep each card and action separate.
        Intent open = new Intent(this, Main.class)
            .setAction(GROUP + "." + host + "." + key + "." + choice)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra("inbox", true).putExtra("mac", host)
            .putExtra("review", ref).putExtra("choice", choice);
        return PendingIntent.getActivity(this, 0, open,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification.Action shortcut(String key, String ref, String label, String choice) {
        return new Notification.Action.Builder((android.graphics.drawable.Icon)null, label,
            inboxTap(key, ref, choice)).build();
    }

    private Notification.Builder inboxCard(String key, String ref, String title, String text) {
        return new Notification.Builder(this, "inbox").setGroup(GROUP)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
            .setContentTitle(title).setContentText(text)
            .setContentIntent(inboxTap(key, ref, ""));
    }

    private Set<String> keys(JSONArray items) throws JSONException {
        Set<String> result = new LinkedHashSet<>();
        if (items != null)
            for (int i=0; i<items.length(); i++) result.add(items.getString(i));
        return result;
    }

    private void updateInbox(JSONArray before, JSONArray after) throws JSONException {
        Set<String> pending = keys(after);
        Set<String> added = new LinkedHashSet<>(pending);
        if (before == null) added.clear(); // First connection is silent.
        else added.removeAll(keys(before));

        int count = 0;
        for (android.service.notification.StatusBarNotification alert : manager.getActiveNotifications()) {
            if (alert.getId() != INBOX || alert.getTag() == null) continue;
            if (!pending.contains(alert.getTag())) manager.cancel(alert.getTag(), INBOX);
            else if (!added.contains(alert.getTag())) count++;
        }
        if (!added.isEmpty()) {
            String reply = Main.exchange(this, prefs.getString("key", ""), host,
                "{\"op\":\"workspace\",\"alertsOnly\":true}");
            if (worker.isShutdown() || !host.equals(prefs.getString("mac", ""))) return;
            JSONObject cards = reply == null ? null : new JSONObject(reply).optJSONObject("alerts");
            for (String key : added) {
                JSONObject card = cards == null ? null : cards.optJSONObject(key);
                String ref = card == null ? "" : card.optString("ref");
                String title = card == null ? "New Inbox item" : card.getString("title");
                String text = ref.isEmpty() ? "Open Inbox to review" : "Tap to review and confirm in Proposer";
                Notification.Builder child = inboxCard(key, ref, title, text)
                    .setStyle(new Notification.BigTextStyle().bigText(text));
                if (!ref.isEmpty()) {
                    boolean scope = card.optBoolean("scopeRequired");
                    child.addAction(shortcut(key, ref, scope ? "Choose scope" : "Approve", scope ? "" : "approve"));
                    child.addAction(shortcut(key, ref, "Deny", "reject"));
                }
                manager.notify(key, INBOX, child.build());
                count++;
            }
        }
        if (count == 0) manager.cancel(INBOX);
        else {
            String text = count == 1 ? "1 Inbox item to review" : count + " Inbox items to review";
            manager.notify(INBOX, inboxCard("summary", "", "Proposer", text)
                .setGroupSummary(true).setOnlyAlertOnce(added.isEmpty()).build());
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        prefs = getSharedPreferences("link", MODE_PRIVATE);
        manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("link", "Mac connection", NotificationManager.IMPORTANCE_LOW));
        manager.createNotificationChannel(new NotificationChannel("updates", "Tasks and PA replies", NotificationManager.IMPORTANCE_DEFAULT));
        manager.createNotificationChannel(new NotificationChannel("inbox", "Inbox and approvals", NotificationManager.IMPORTANCE_DEFAULT));
        startForeground(1, notification("link", "Listening for updates from your Mac", null));
        host = prefs.getString("mac", "");
        worker.execute(this::listen);
    }

    private void listen() {
        String key = "seen-" + host;
        String last = prefs.getString(key, "");
        String next = Main.exchange(this, prefs.getString("key", ""), host, "watch:" + last);
        if (worker.isShutdown() || !host.equals(prefs.getString("mac", ""))) return;
        int delay = 0;
        try {
            JSONObject now = new JSONObject(next == null ? "" : next);
            now.getString("tasks");
            now.getLong("reply");
            if (!last.isEmpty() && !next.equals(last)) {
                JSONObject old = new JSONObject(last);
                if (!old.getString("tasks").equals(now.getString("tasks")))
                    manager.notify(2, notification("updates", "Your open tasks changed", null));
                if (now.getLong("reply") > old.getLong("reply"))
                    manager.notify(3, notification("updates", "New PA reply", now.getString("thread")));
            }
            if (!next.equals(last)) {
                JSONArray before = last.isEmpty() ? null : new JSONObject(last).optJSONArray("inbox");
                updateInbox(before, now.optJSONArray("inbox"));
            }
            if (!next.equals(last)) prefs.edit().putString(key, next).apply();
            retry = 5;
        } catch (JSONException | SecurityException unavailable) {
            delay = retry;
            retry = Math.min(120, retry * 2);
        }
        if (!worker.isShutdown()) {
            try { worker.schedule(this::listen, delay, TimeUnit.SECONDS); }
            catch (RejectedExecutionException stopped) { /* Service stopped during shutdown. */ }
        }
    }

    @Override public void onDestroy() {
        worker.shutdownNow();
        for (android.service.notification.StatusBarNotification alert : manager.getActiveNotifications())
            if (alert.getId() == INBOX) manager.cancel(alert.getTag(), INBOX);
        super.onDestroy();
    }
}
