package org.proposer;

import android.graphics.Color;
import android.graphics.Typeface;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.*;
import android.view.View;
import android.widget.*;
import org.json.*;
import java.util.ArrayList;
import static org.proposer.Main.*;

// The phone receives verified presentation nodes, never a browser or script.
final class WidgetViews {
    private static void span(SpannableStringBuilder text, int start, Object style) {
        text.setSpan(style, start, text.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    private static void newline(SpannableStringBuilder text) {
        if (text.length() > 0 && text.charAt(text.length() - 1) != '\n') text.append('\n');
    }

    private static void append(SpannableStringBuilder text, JSONArray nodes, int depth, boolean ordered)
            throws JSONException {
        if (depth > 11) throw new JSONException("Invalid widget depth");
        int number = 0;
        for (int i = 0; i < nodes.length(); i++) {
            Object node = nodes.get(i);
            if (node instanceof String) {
                text.append((String) node);
                continue;
            }
            JSONObject element = nodes.getJSONObject(i);
            String tag = element.getString("tag");
            if (tag.equals("br")) {
                text.append('\n');
                continue;
            }
            boolean block = tag.matches("div|p|h[123]|ul|ol|li");
            if (block) newline(text);
            int start = text.length();
            if (tag.equals("li")) text.append(ordered ? (++number) + ". " : "• ");
            append(text, element.getJSONArray("children"), depth + 1, tag.equals("ol"));
            if (start == text.length()) continue;
            if (tag.matches("h[123]|b|strong")) span(text, start, new StyleSpan(Typeface.BOLD));
            if (tag.matches("i|em")) span(text, start, new StyleSpan(Typeface.ITALIC));
            if (tag.equals("code")) span(text, start, new TypefaceSpan("monospace"));
            if (tag.matches("h[123]")) span(text, start, new RelativeSizeSpan(1.8f - 0.2f * (tag.charAt(1) - '0')));
            JSONObject style = element.getJSONObject("style");
            String fg = style.optString("color"), bg = style.optString("backgroundColor");
            if (fg.matches("#[a-fA-F0-9]{6}")) span(text, start, new ForegroundColorSpan(Color.parseColor(fg)));
            if (bg.matches("#[a-fA-F0-9]{6}")) span(text, start, new BackgroundColorSpan(Color.parseColor(bg)));
            if (block) newline(text);
        }
    }

    static void add(Main app, LinearLayout parent, JSONArray views) throws JSONException {
        if (views == null || views.length() == 0) return;
        HorizontalScrollView scroll = new HorizontalScrollView(app);
        LinearLayout buttons = new LinearLayout(app);
        scroll.addView(buttons);
        if (views.length() > 1) parent.addView(scroll);
        TextView content = app.label(parent, "", 15, false);
        content.setLineSpacing(app.dp(3), 1);
        ArrayList<TextView> labels = new ArrayList<>();
        for (int i = 0; i < views.length(); i++) {
            JSONObject view = views.getJSONObject(i);
            SpannableStringBuilder text = new SpannableStringBuilder();
            append(text, view.getJSONArray("nodes"), 0, false);
            TextView button = app.label(buttons, view.getString("label"), 14, true);
            button.setPadding(app.dp(10), app.dp(12), app.dp(10), app.dp(12));
            labels.add(button);
            button.setOnClickListener(v -> {
                content.setText(text);
                for (TextView label : labels) {
                    label.setSelected(label == v);
                    label.setTextColor(label == v ? ACCENT : DIM);
                    label.setBackgroundColor(label == v ? LINE : PANEL);
                }
            });
        }
        labels.get(0).performClick();
    }

    // Use a local timer too, so cached or offline views cannot outlive the tile.
    static void expire(View card, long deadline) {
        Runnable hide = new Runnable() {
            public void run() {
                long delay = deadline - System.currentTimeMillis();
                if (delay <= 0) card.setVisibility(View.GONE);
                else card.postDelayed(this, Math.min(60000, delay));
            }
        };
        card.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            public void onViewAttachedToWindow(View v) { hide.run(); }
            public void onViewDetachedFromWindow(View v) { v.removeCallbacks(hide); }
        });
    }
}
