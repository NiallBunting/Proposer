package org.proposer;

import android.app.*;
import android.content.*;
import android.os.IBinder;
import org.json.*;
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
        boolean inbox = channel.equals("inbox");
        if (inbox) {
            open.setAction("org.proposer.OPEN_INBOX");
            open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        }
        open.putExtra("inbox", inbox);
        open.putExtra("tasks", tasks);
        PendingIntent tap = PendingIntent.getActivity(this, inbox ? 4 : tasks ? 2 : thread == null ? 0 : 1, open,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, channel)
            .setContentTitle("Proposer").setContentText(message)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setOngoing(channel.equals("link"))
            .setAutoCancel(!channel.equals("link")).build();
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
            if (now.has("inbox")) {
                JSONArray before = last.isEmpty() ? null : new JSONObject(last).optJSONArray("inbox");
                JSONArray after = now.getJSONArray("inbox");
                if (after.length() == 0) manager.cancel(4);
                else if (before != null) {
                    java.util.Set<String> seen = new java.util.HashSet<>();
                    for (int i=0; i<before.length(); i++) seen.add(before.getString(i));
                    for (int i=0; i<after.length(); i++) {
                        if (!seen.contains(after.getString(i))) {
                            manager.notify(4, notification("inbox", "New Inbox item to review", null));
                            break;
                        }
                    }
                }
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
        super.onDestroy();
    }
}
