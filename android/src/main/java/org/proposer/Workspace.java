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
                    if (a.has("pipeLabel")) app.label(box, a.getString("pipeLabel"), 14, true).setTextColor(ACCENT);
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
            new InputViews(app,list).events(data,home);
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

    private TextView diffText(LinearLayout parent, CharSequence text) {
        TextView view = app.label(parent, "", 14, false);
        view.setTypeface(android.graphics.Typeface.MONOSPACE);
        view.setText(text);
        view.setTextIsSelectable(true);
        return view;
    }

    private void showDiff(LinearLayout parent, String diff, JSONObject item) throws JSONException {
        android.text.SpannableString text = new android.text.SpannableString(diff);
        JSONArray marks = item.optJSONArray("highlights");
        JSONArray gaps = item.optJSONArray("gaps");
        boolean captured = diff.startsWith("===");
        int mark = 0, gap = 0, block = 0, line = 0;
        for (int i = 0; i <= diff.length(); line++) {
            if (gaps != null && gap < gaps.length() && gaps.getJSONObject(gap).getInt("at") == line) {
                if (i > block) diffText(parent, text.subSequence(block, i - 1));
                context(parent, gaps.getJSONObject(gap++).getString("text"), line == (captured ? 3 : 0), false);
                block = i;
            }
            if (i == diff.length()) break;
            int end = diff.indexOf('\n', i);
            if (end < 0) end = diff.length();
            char sign = diff.charAt(i);
            if ((sign == '+' || sign == '-') && !(line < 3 && captured)) {
                boolean add = sign == '+';
                text.setSpan(new android.text.style.BackgroundColorSpan(add ? 0xff17543b : 0xff713440),
                    i, end, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                while (marks != null && mark < marks.length() && marks.getJSONArray(mark).getInt(0) < end) {
                    JSONArray range = marks.getJSONArray(mark++);
                    int start = range.getInt(0), stop = range.getInt(1);
                    if (start > i && start < stop && stop <= end)
                        text.setSpan(new android.text.style.BackgroundColorSpan(add ? 0xff24734d : 0xffa34151),
                            start, stop, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
            }
            i = end + 1;
        }
        if (block < diff.length()) diffText(parent, text.subSequence(block, diff.length()));
        if (gaps != null && gap < gaps.length())
            context(parent, gaps.getJSONObject(gap).getString("text"), false, true);
    }

    private void context(LinearLayout parent, String text, boolean first, boolean last) {
        String[] lines = text.split("\n", -1);
        TextView top = diffText(parent, "");
        TextView below = app.label(parent, "Show more below", 14, true);
        TextView above = app.label(parent, "Show more above", 14, true);
        TextView bottom = diffText(parent, "");
        for (TextView button : new TextView[]{below, above}) {
            button.setTextColor(ACCENT);
            button.setMinHeight(app.dp(48));
            button.setGravity(Gravity.CENTER);
        }
        class Context {
            int start = 0, end = lines.length;
            void render() {
                top.setVisibility(start == 0 ? View.GONE : View.VISIBLE);
                bottom.setVisibility(end == lines.length ? View.GONE : View.VISIBLE);
                below.setVisibility(first || start == end ? View.GONE : View.VISIBLE);
                above.setVisibility(last || start == end ? View.GONE : View.VISIBLE);
                if (start > 0) top.setText(" " + String.join("\n ", java.util.Arrays.copyOfRange(lines, 0, start)));
                if (end < lines.length) bottom.setText(" " + String.join("\n ", java.util.Arrays.copyOfRange(lines, end, lines.length)));
            }
        }
        Context state = new Context();
        below.setOnClickListener(v -> { state.start = Math.min(state.end, state.start + 10); state.render(); });
        above.setOnClickListener(v -> { state.end = Math.max(state.start, state.end - 10); state.render(); });
        state.render();
    }

    void review(JSONObject item, boolean inline) throws JSONException {
        String ref = item.getString("ref");
        java.util.function.Consumer<String> decide = action -> {
            if (inline) app.decideInChat(list, ref, action);
            else app.decide(ref, action);
        };
        String choiceHint = inline ? "" : app.shortcutFor(ref);
        boolean deny = "reject".equals(choiceHint);
        boolean approve = "approve".equals(choiceHint) && !item.has("choices") && !item.optBoolean("stale");
        if (!inline) link(list, "Back to Inbox", () -> app.open("Inbox"));
        LinearLayout box = panel();
        if (item.has("pipeSteps")) {
            app.label(box, item.getString("pipeLabel"), 15, true).setTextColor(ACCENT);
            app.label(box, "Check the source and proposed action. Only the marked step is up for approval.", 14, false);
            JSONArray steps = item.getJSONArray("pipeSteps");
            LinearLayout chain = app.fold(box, "pipe/" + ref, "Inspect pipe", false);
            for (int i = 0; i < steps.length(); i++) app.label(chain, steps.getString(i), 14, false);
        }
        if (!inline) app.label(box, item.getString("title"), 18, true);
        if (item.has("destination")) app.label(box, item.getString("destination"), 15, false).setTextColor(ACCENT);
        facts(box, item);
        link(box, "View input #" + item.getLong("input"), () -> app.inspect(item.optLong("input")));
        if (!inline && item.has("chat")) link(box, "View chat", () -> app.openThread(item.optString("chat")));
        if (item.optBoolean("stale")) {
            note("This request is no longer available for approval.");
        } else {
            if (item.has("explanation")) note(item.getString("explanation"));
            boolean excerpt = item.optBoolean("excerpt");
            if (item.has("diff")) {
                note(excerpt ? "Requested edit · − remove / + add" : "Proposed changes");
                showDiff(panel(), item.getString("diff"), item);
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
            if (deny) {
                app.button(list,"Confirm denial",() -> decide.accept("reject"));
                return;
            }
            if (approve) {
                app.button(list,"Confirm approval",() -> decide.accept("approve"));
                return;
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
            if (name.equals("File diff")) {
                showDiff(content, field.getString("text"), field);
                continue;
            }
            TextView value = app.label(content, field.getString("text"), 16, false);
            value.setTextIsSelectable(true);
        }
        new android.app.AlertDialog.Builder(app).setTitle("Untrusted original")
            .setView(scroll).setPositiveButton("Close", null).show();
    }

    private void history(JSONObject event) throws JSONException {
        TextView back = app.label(list, "‹   Back", 15, true);
        back.setTextColor(ACCENT);
        back.setMinHeight(app.dp(44));
        back.setOnClickListener(v -> app.leaveHistory());
        String topic = event.getString("topic");
        app.label(list, InputViews.name(topic) + "  ·  " + InputViews.date(event.getString("created"), false), 17, true);
        if (event.has("chat")) {
            String agent = topic.equals("task.due") ? "Schedule" : topic.equals("dream.run") ? "Dreamer"
                : topic.equals("chat.received") ? "PA" : "Proposer";
            TextView chat = app.button(list, "View " + agent + " chat", () -> app.openThread(event.optString("chat")));
            app.card(chat, PANEL);
            chat.setTextColor(ACCENT);
            android.graphics.drawable.Drawable icon = app.getDrawable(R.drawable.nav_chat).mutate();
            icon.setTint(ACCENT);
            chat.setCompoundDrawablesWithIntrinsicBounds(icon, null, null, null);
        } else if (event.has("canViewOriginal") || topic.equals("task.due") || topic.equals("dream.run")) {
            note(event.optBoolean("chatRestricted") ? "Chat requires approval access for this phone in Settings → Devices on the Mac."
                : "Chat unavailable. Check that the Mac app is updated and restarted.");
        }
        LinearLayout summary = panel();
        app.label(summary, event.getString("status"), 16, true);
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
            if (event.optBoolean("canDismissMessage")) {
                link(summary, "Dismiss", () -> app.acknowledge("dismissMessage", id));
            } else if (command.equals("dismissTile")) {
                link(summary, "Dismiss widget", () ->
                    new android.app.AlertDialog.Builder(app).setTitle("Dismiss this widget?")
                        .setMessage("This removes it from Overview on your Mac and paired phones. The run stays in Inputs.")
                        .setNegativeButton("Cancel", null)
                        .setPositiveButton("Dismiss", (dialog, which) -> app.acknowledge(command, id)).show());
            }
        }
        if (!event.isNull("parent")) link(list, "View input #" + event.getLong("parent"),
            () -> app.inspect(event.optLong("parent")));
        LinearLayout start = app.fold(list, "start/" + event.getLong("id"), "Start details", false);
        app.label(start, InputViews.name(topic) + " · #" + event.getLong("id") + "\n" + event.getString("created") + " UTC", 14, false);
        if (event.has("steps")) timeline(event);
        JSONArray children = event.getJSONArray("children");
        for (int i = 0; i < children.length(); i++) {
            JSONObject child = children.getJSONObject(i);
            link(list, "#" + child.getLong("id") + "   " + InputViews.name(child.getString("topic")) + "  ·  " + child.getString("status"),
                () -> app.inspect(child.optLong("id")));
        }
    }

    private void timeline(JSONObject event) throws JSONException {
        InputViews views = new InputViews(app,list);
        JSONArray steps = event.optJSONArray("steps");
        app.label(list, "Processing history", 18, true);
        if (event.has("progress")) app.label(list, event.getString("progress"), 14, false);
        if (steps.length() == 0) note("No processing steps available on this device.");
        boolean reader = false;
        for (int i = 0; i < steps.length(); i++)
            if (steps.getJSONObject(i).has("items")) reader = true;
        if (reader) note("Reader answers are unverified. Policy checks their format and controls what can be shared.");
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.getJSONObject(i);
            String role = step.getString("role");
            LinearLayout box = views.step(role, step.optBoolean("warning"), i == steps.length()-1);
            String heading = role;
            if (step.has("round")) heading += "  ·  Round " + step.getInt("round");
            String at = step.optString("at");
            if (!at.isEmpty()) heading += "  ·  " + InputViews.date(at, true);
            app.label(box, heading, 14, true).setTextColor(InputViews.tone(role));
            TextView title = app.label(box, (role.equals("Proposer") ? "Decision · " : "") + step.getString("title"), 15, false);
            if (step.optBoolean("warning")) title.setTextColor(0xffffb18a);
            if (!step.isNull("note")) app.label(box, step.getString("note"), 14, false);
            JSONArray items = step.optJSONArray("items");
            if (items != null) {
                for (int j = 0; j < items.length(); j++) {
                    JSONObject item = items.getJSONObject(j);
                    LinearLayout question = new LinearLayout(app);
                    question.setOrientation(LinearLayout.VERTICAL);
                    box.addView(question);
                    app.card(question, PANEL);
                    app.label(question, "Q" + item.getInt("number") + "   " + item.getString("prompt"), 15, false);
                    if (item.has("options")) app.label(question, item.getString("options"), 14, false).setTextColor(DIM);
                    if (item.has("answer")) {
                        TextView answer = app.label(question, item.getString("answer"), 15, true);
                        answer.setTextColor(InputViews.tone(role));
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
