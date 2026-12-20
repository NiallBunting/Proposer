package org.proposer;

import android.view.*;
import android.widget.*;
import org.json.*;
import static org.proposer.Main.*;

final class Workspace {
    private final Main app;
    private final LinearLayout list;

    Workspace(Main app, LinearLayout list) {
        this.app = app;
        this.list = list;
    }

    private LinearLayout panel() {
        LinearLayout box = new LinearLayout(app);
        box.setOrientation(LinearLayout.VERTICAL);
        list.addView(box);
        app.card(box, PANEL);
        return box;
    }

    private void section(String name, int count, String destination) {
        TextView title = app.label(list, name + "   " + count + (destination == null ? "" : "   ›"), 17, true);
        title.setPadding(app.dp(4), app.dp(18), 0, app.dp(9));
        if (destination != null) {
            title.setTextColor(ACCENT);
            title.setOnClickListener(v -> app.open(destination));
        }
    }

    private void note(String text) {
        app.label(list, text, 14, false).setTextColor(DIM);
    }

    void render(String tab, JSONObject data) throws JSONException {
        if (data.has("preview")) {
            review(data.getJSONObject("preview"),false);
            return;
        }
        if (data.has("history")) {
            history(data.getJSONObject("history"));
            return;
        }
        if (data.has("project")) {
            String project = data.getString("project");
            if (data.has("file")) {
                note(data.getString("file"));
                TextView content = app.label(list, data.getString("content"), 16, false);
                content.setTextIsSelectable(true);
                content.setLineSpacing(app.dp(4), 1);
            } else {
                JSONArray files = data.getJSONArray("files");
                if (files.length() == 0) note("No text files in this workspace.");
                for (int i = 0; i < files.length(); i++) {
                    String file = files.getString(i);
                    TextView v = app.label(list, file, 15, false);
                    app.card(v, PANEL);
                    v.setOnClickListener(view -> app.document(project, file));
                }
            }
            return;
        }

        boolean home = tab.equals("Overview");
        if (data.optBoolean("limited")) {
            note("For full access, open Settings → Devices on your Mac and enable workspace access.");
            if (!home && !tab.equals("To-do")) return;
            for (int i = 0; i < data.getJSONArray("tasks").length(); i++) {
                JSONObject task = data.getJSONArray("tasks").getJSONObject(i);
                app.label(panel(), task.getString("project") + "  ·  " + task.getString("text"), 15, false);
            }
            return;
        }
        if (home) outputs(data.getJSONArray("tiles"), true);
        if (home || tab.equals("Inbox")) {
            JSONArray approvals = data.getJSONArray("approvals");
            if (home || approvals.length() > 0) section("Approvals", approvals.length(), home ? "Inbox" : null);
            if (home && approvals.length() == 0) note("No pending approvals.");
            if (approvals.length() > 0) {
                for (int i = 0; i < (home ? Math.min(2, approvals.length()) : approvals.length()); i++) {
                    JSONObject a = approvals.getJSONObject(i);
                    LinearLayout box = panel();
                    long id = a.getLong("event");
                    if (a.has("ref")) {
                        app.label(box, a.getString("title"), 16, true);
                        facts(box, a);
                        link(box, "Review", () -> app.review(a.optString("ref")));
                        box.setOnClickListener(v -> app.review(a.optString("ref")));
                    } else {
                        link(box, "#" + id + "   " + a.getString("title"), () -> app.inspect(id));
                    }
                }
                if (!approvals.getJSONObject(0).has("ref"))
                    note("To decide here, enable approvals for this phone in Settings → Devices on your Mac.");
            }
            if (!home) {
                JSONArray inbox = data.getJSONArray("inbox");
                if (approvals.length() == 0 && inbox.length() == 0) note("All caught up.");
                outputs(inbox, false);
            }
        }
        if (home || tab.equals("To-do")) tasks(data.getJSONArray("tasks"), home);
        if (home || tab.equals("Projects")) {
            JSONArray projects = data.getJSONArray("projects");
            if (home) section("Projects", projects.length(), "Projects");
            if (projects.length() == 0) note("No projects yet.");
            for (int i = 0; i < (home ? Math.min(3, projects.length()) : projects.length()); i++) {
                JSONObject project = projects.getJSONObject(i);
                TextView title = app.label(list, project.getString("name") + "   ›", 16, true);
                app.card(title, PANEL);
                title.setOnClickListener(v -> app.files(project.optString("id")));
            }
        }
        if (home || tab.equals("Inputs")) {
            JSONArray inputs = data.getJSONArray("inputs");
            if (home) section("Recent inputs", Math.min(inputs.length(), 4), "Inputs");
            else {
                java.util.Set<String> sources = new java.util.LinkedHashSet<>();
                sources.add("");
                for (int i = 0; i < inputs.length(); i++) sources.add(inputs.getJSONObject(i).getString("topic"));
                if (!sources.contains(app.inputFilter)) app.inputFilter = "";
                String[] types = sources.toArray(new String[0]);
                String[] names = types.clone();
                names[0] = "All sources";
                link(list, "Latest 100 events  ·  " + (app.inputFilter.isEmpty() ? names[0] : app.inputFilter),
                    () -> new android.app.AlertDialog.Builder(app).setTitle("Filter inputs")
                        .setItems(names, (dialog, i) -> app.filterInputs(types[i])).show());
            }
            if (inputs.length() == 0) note("No recent inputs.");
            for (int i = 0; i < (home ? Math.min(4, inputs.length()) : inputs.length()); i++) {
                JSONObject e = inputs.getJSONObject(i);
                if (!home && !app.inputFilter.isEmpty() && !app.inputFilter.equals(e.getString("topic"))) continue;
                LinearLayout box = panel();
                String state = e.isNull("action") ? e.getString("state") : e.getString("action");
                app.label(box, "#" + e.getInt("id") + "   " + e.getString("topic").replace('.', ' ') + "   ›", 15, true);
                app.label(box, state.replace('_',' ') + "  ·  " + e.getString("created") + " UTC", 13, false).setTextColor(DIM);
                box.setOnClickListener(v -> app.inspect(e.optLong("id")));
            }
        }
    }

    private void tasks(JSONArray tasks, boolean home) throws JSONException {
        if (home) section("To-do", tasks.length(), "To-do");
        if (tasks.length() == 0) note("You’re all caught up.");
        String previous = "";
        LinearLayout box = null;
        for (int i = 0; i < (home ? Math.min(3, tasks.length()) : tasks.length()); i++) {
            JSONObject task = tasks.getJSONObject(i);
            String project = task.getString("project");
            if (!previous.equals(project)) {
                box = panel();
                app.label(box, app.projectName(project), 14, true).setTextColor(DIM);
                previous = project;
            }
            if (task.has("input"))
                link(box, task.getString("text") + "  ·  Input #" + task.getLong("input"),
                    () -> app.inspect(task.optLong("input")));
            else link(box, "○   " + task.getString("text"), () -> new android.app.AlertDialog.Builder(app)
                .setTitle(app.projectName(project)).setMessage(task.optString("text"))
                .setNegativeButton("Close", null)
                .setPositiveButton("View task file", (dialog, which) -> app.document(project, "TASKS.md")).show());
        }
    }

    private void outputs(JSONArray items, boolean tile) throws JSONException {
        boolean wide = app.getResources().getConfiguration().screenWidthDp >= 680;
        LinearLayout row = null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            long expiry = Long.MAX_VALUE;
            if (tile && item.has("expiresAt")) {
                try { expiry = java.time.Instant.parse(item.getString("expiresAt")).toEpochMilli(); }
                catch (java.time.DateTimeException invalid) { continue; }
                if (expiry <= System.currentTimeMillis()) continue;
            }
            LinearLayout box;
            if (tile && wide && item.optInt("columns", 1) == 1) {
                if (row == null) {
                    row = new LinearLayout(app);
                    row.setWeightSum(2);
                    list.addView(row);
                }
                box = new LinearLayout(app);
                box.setOrientation(LinearLayout.VERTICAL);
                row.addView(box, new LinearLayout.LayoutParams(0, -2, 1));
                app.card(box, PANEL);
                if (row.getChildCount() == 2) row = null;
            } else {
                row = null;
                box = panel();
            }
            if (tile) box.setMinimumHeight(app.dp(215 * Math.max(1, Math.min(3, item.optInt("rows", 1)))));
            if (expiry != Long.MAX_VALUE) WidgetViews.expire(box, expiry);
            boolean unread = !tile && !item.getBoolean("read");
            String meta = (tile ? "" : unread ? "Unread notification · " : "Notification · ") + app.projectName(item.getString("project"));
            app.label(box, meta + "  ·  " + item.getString("at") + " UTC", 13, false).setTextColor(unread ? ACCENT : DIM);
            if (expiry != Long.MAX_VALUE)
                app.label(box, "Until " + java.text.DateFormat.getDateTimeInstance(
                    java.text.DateFormat.SHORT, java.text.DateFormat.SHORT).format(new java.util.Date(expiry)), 13, false)
                    .setTextColor(DIM);
            app.label(box, item.getString("title"), 18, true);
            app.label(box, item.getString("message"), 15, false);
            if (tile) WidgetViews.add(app, box, item.optJSONArray("views"));
            box.setOnClickListener(v -> app.inspect(item.optLong("id")));
            app.label(box, "View source   ›", 14, true).setTextColor(ACCENT);
            JSONArray bars = item.optJSONArray("bars");
            if (bars == null) continue;
            double max = 0;
            for (int j = 0; j < bars.length(); j++) max = Math.max(max, bars.getJSONObject(j).getDouble("value"));
            for (int j = 0; j < bars.length(); j++) {
                JSONObject bar = bars.getJSONObject(j);
                app.label(box, bar.getString("label") + "   " + bar.getString("value"), 14, true);
                LinearLayout track = new LinearLayout(app);
                track.setBackgroundColor(LINE);
                box.addView(track, new LinearLayout.LayoutParams(-1, app.dp(7)));
                track.setWeightSum(1);
                View fill = new View(app);
                fill.setBackgroundColor(ACCENT);
                float ratio = max == 0 ? 0 : (float)(bar.getDouble("value") / max);
                track.addView(fill, new LinearLayout.LayoutParams(0, -1, ratio));
            }
        }
    }

    private void link(LinearLayout parent, String title, Runnable action) {
        TextView row = app.label(parent, title + "   ›", 15, false);
        row.setTextColor(ACCENT);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinHeight(app.dp(48));
        row.setOnClickListener(v -> action.run());
    }

    private void facts(LinearLayout box, JSONObject item) throws JSONException {
        app.label(box, "Triggered by  " + item.getString("trigger"), 14, false).setTextColor(DIM);
        app.label(box, "Why  " + item.getString("reason"), 14, false);
    }

    void review(JSONObject item, boolean inline) throws JSONException {
        String ref = item.getString("ref");
        java.util.function.Consumer<String> decide = action -> {
            if (inline) app.decideInChat(list, ref, action);
            else app.decide(ref, action);
        };
        if (!inline) link(list, "Back to Inbox", () -> app.open("Inbox"));
        LinearLayout box = panel();
        if (!inline) app.label(box, item.getString("title"), 18, true);
        if (item.has("destination")) app.label(box, item.getString("destination"), 15, false).setTextColor(ACCENT);
        facts(box, item);
        link(box, "View input #" + item.getLong("input"), () -> app.inspect(item.optLong("input")));
        if (!inline && item.has("chat")) link(box, "View chat", () -> app.openThread(item.optString("chat")));
        if (item.optBoolean("stale")) {
            note("File changed. Refresh this proposal on your Mac before approving.");
        } else {
            if (item.has("explanation")) note(item.getString("explanation"));
            boolean excerpt = item.optBoolean("excerpt");
            if (item.has("diff")) {
                note(excerpt ? "Requested edit · − remove / + add" : "Proposed changes");
                String diff = item.getString("diff");
                android.text.SpannableString text = new android.text.SpannableString(diff);
                for (int i=0; i<diff.length();) {
                    int end = diff.indexOf('\n',i);
                    if (end < 0) end = diff.length();
                    char sign = diff.charAt(i);
                    if (sign=='+' || sign=='-')
                        text.setSpan(new android.text.style.BackgroundColorSpan(sign=='+' ? 0xff17543b : 0xff713440),
                            i,end,android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    i = end+1;
                }
                TextView view = app.label(panel(), "", 14, false);
                view.setTypeface(android.graphics.Typeface.MONOSPACE);
                view.setText(text);
                view.setTextIsSelectable(true);
            } else if (item.has("before")) {
                note(excerpt ? "Matched text" : "Current file");
                app.label(panel(),item.getString("before"),14,false);
                note(excerpt ? "Replacement" : "File after approval");
                app.label(panel(),item.getString("after"),14,false);
            } else app.label(panel(),item.getString("content"),15,false).setTextIsSelectable(true);
            if (excerpt) {
                LinearLayout args = app.fold(list, "edit-" + ref, "Exact arguments", false);
                app.label(args, item.getString("content"), 14, false).setTextIsSelectable(true);
            }
            if (item.has("choices")) {
                JSONArray choices = item.getJSONArray("choices");
                for (int i=0; i<choices.length(); i++) {
                    JSONObject choice = choices.getJSONObject(i);
                    app.button(list, choice.getString("label"), () -> decide.accept(choice.optString("action")));
                }
            } else app.button(list,"Approve",() -> decide.accept("approve"));
        }
        TextView reject = app.button(list,"Reject",() -> decide.accept("reject"));
        app.card(reject,PANEL);
        reject.setTextColor(INK);
    }

    void original(JSONArray fields) throws JSONException {
        ScrollView scroll = new ScrollView(app);
        LinearLayout content = new LinearLayout(app);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setBackgroundColor(PAPER);
        content.setPadding(app.dp(18), app.dp(10), app.dp(18), app.dp(18));
        scroll.addView(content);
        for (int i = 0; i < fields.length(); i++) {
            JSONObject field = fields.getJSONObject(i);
            String name = field.getString("label");
            app.label(content, name, 14, true).setTextColor(ACCENT);
            TextView value = app.label(content, field.getString("text"), 16, false);
            value.setTextIsSelectable(true);
            if (name.equals("File diff")) value.setTypeface(android.graphics.Typeface.MONOSPACE);
        }
        new android.app.AlertDialog.Builder(app).setTitle("Untrusted original")
            .setView(scroll).setPositiveButton("Close", null).show();
    }

    private void history(JSONObject event) throws JSONException {
        TextView back = app.label(list, "‹   Back", 15, true);
        back.setTextColor(ACCENT);
        back.setMinHeight(app.dp(44));
        back.setOnClickListener(v -> app.leaveHistory());
        LinearLayout summary = panel();
        app.label(summary, event.getString("topic").replace('.', ' ') + "  ·  " + event.getString("created") + " UTC", 13, false).setTextColor(DIM);
        app.label(summary, event.getString("status"), 18, true);
        if (event.has("progress")) app.label(summary, event.getString("progress"), 14, false);
        if (event.optBoolean("canViewOriginal"))
            link(summary, "View original input", () -> app.original(event.optLong("id")));
        else if (event.has("canViewOriginal"))
            app.label(summary, "Original available on Mac. Enable originals in Settings → Devices to view it here.", 13, false).setTextColor(DIM);
        JSONArray reviews = event.optJSONArray("reviews");
        if (reviews != null) {
            for (int i = 0; i < reviews.length(); i++) {
                JSONObject review = reviews.getJSONObject(i);
                link(summary, "Review · " + review.getString("title"), () -> app.review(review.optString("ref")));
            }
        } else if (event.optBoolean("pendingSender")) app.label(summary, "Sender sharing awaits a decision in Inbox.", 14, false);
        if (event.has("schedule")) app.label(summary, event.getString("schedule"), 15, false);
        if (event.has("task")) app.label(summary, event.getString("task"), 16, true);
        if (event.has("tool")) app.label(summary, "Tool  ·  " + event.getString("tool"), 14, false);
        if (event.has("target")) app.label(summary, "Project  ·  " + app.projectName(event.getString("target")), 14, false);
        if (event.has("output")) {
            JSONObject item = event.getJSONObject("output");
            app.label(summary, item.getString("title"), 17, true);
            app.label(summary, item.getString("message"), 15, false).setTextIsSelectable(true);
        }
        if (event.has("control") || event.optBoolean("canDismissMessage")) {
            long id = event.getLong("id");
            String command = event.optString("control");
            if (command.equals("readMessage")) link(summary, "Mark as read", () -> app.acknowledge(command, id));
            boolean message = event.optBoolean("canDismissMessage");
            if (message || command.equals("dismissTile")) link(summary, message ? "Dismiss notification" : "Dismiss widget", () ->
                new android.app.AlertDialog.Builder(app).setTitle(message ? "Dismiss this notification?" : "Dismiss this widget?")
                    .setMessage("This removes it from " + (message ? "Inbox" : "Overview") +
                        " on your Mac and paired phones. The run stays in Inputs.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Dismiss", (dialog, which) -> app.acknowledge(message ? "dismissMessage" : command, id)).show());
        }
        if (event.has("chat")) link(summary, "Open conversation", () -> app.openThread(event.optString("chat")));
        if (!event.isNull("parent")) link(list, "Source event #" + event.getLong("parent"),
            () -> app.inspect(event.optLong("parent")));
        JSONArray children = event.getJSONArray("children");
        for (int i = 0; i < children.length(); i++) {
            JSONObject child = children.getJSONObject(i);
            link(list, "#" + child.getLong("id") + "   " + child.getString("topic") + "  ·  " + child.getString("status"),
                () -> app.inspect(child.optLong("id")));
        }
        JSONArray steps = event.optJSONArray("steps");
        if (steps == null) return;
        section("Processing history", steps.length(), null);
        if (steps.length() == 0) note("No processing steps available on this device.");
        boolean reader = false;
        for (int i = 0; i < steps.length(); i++)
            if (steps.getJSONObject(i).has("items")) reader = true;
        if (reader) note("Reader answers are unverified. Policy checks their format and controls what can be shared.");
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.getJSONObject(i);
            LinearLayout box = panel();
            String heading = step.getString("role");
            if (step.has("round")) heading += "  ·  Round " + step.getInt("round");
            String at = step.optString("at");
            if (!at.isEmpty()) heading += "  ·  " + (at.length() == 19 ? at.substring(11) : at) + " UTC";
            app.label(box, heading, 13, true).setTextColor(ACCENT);
            TextView title = app.label(box, step.getString("title"), 16, true);
            if (step.optBoolean("warning")) title.setTextColor(0xffffb18a);
            if (!step.isNull("note")) app.label(box, step.getString("note"), 14, false);
            JSONArray items = step.optJSONArray("items");
            if (items != null) {
                for (int j = 0; j < items.length(); j++) {
                    JSONObject item = items.getJSONObject(j);
                    app.label(box, "Q" + item.getInt("number") + "   " + item.getString("prompt"), 15, false);
                    if (item.has("options")) app.label(box, item.getString("options"), 14, false).setTextColor(DIM);
                    if (item.has("answer")) {
                        TextView answer = app.label(box, item.getString("answer"), 15, true);
                        app.card(answer, PAPER);
                        if (item.optBoolean("rejected")) answer.setTextColor(0xffffb18a);
                    }
                }
            } else if (step.has("answer")) {
                app.label(box, "Unverified answer · " + step.getString("answer"), 15, false);
            }
            String detail = step.optString("detail");
            if (!detail.isEmpty()) {
                String key = "history/" + event.getLong("id") + "/" + i;
                LinearLayout body = app.fold(box, key, "More details", false);
                app.label(body, detail, 15, false).setTextIsSelectable(true);
            }
        }
    }
}
