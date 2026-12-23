package org.proposer;

import android.graphics.drawable.GradientDrawable;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import static org.proposer.Main.*;

final class InputViews {
    private final Main app;
    private final LinearLayout list;
    private static final int BLUE=0xff9fc9ff, PURPLE=0xffcbb2ff, GREEN=0xff8ce0c3,
        AMBER=0xffffcf8f, RED=0xffffa6a6;

    InputViews(Main app, LinearLayout list) {
        this.app=app;
        this.list=list;
    }

    static String name(String topic) {
        switch(topic) {
            case "": return "All sources";
            case "email.received": return "Email received";
            case "file.changed": return "File change";
            case "calendar.changed": return "Calendar change";
            case "plugin.input": return "Tool input";
            case "output.requested": return "Tool output";
            case "review.due": return "Project review";
            case "owner.edit": return "Workspace edit";
            case "task.due": return "Scheduled task";
            case "dream.run": return "Dreamer";
            case "proposer.command": return "Proposer command";
            case "proposal.requested": return "Proposal";
            case "chat.received": return "Chat message";
            default: return topic.replace('.', ' ');
        }
    }

    private int icon(String topic) {
        switch(topic) {
            case "email.received": return R.drawable.tool_mail;
            case "file.changed": case "plugin.input": return R.drawable.input_filetext;
            case "calendar.changed": return R.drawable.tool_calendar_days;
            case "output.requested": return R.drawable.input_wrench;
            case "review.due": return R.drawable.tool_folder_open;
            case "owner.edit": return R.drawable.input_pencil;
            case "task.due": return R.drawable.input_clock3;
            case "dream.run": return R.drawable.input_moon;
            case "chat.received": return R.drawable.nav_chat;
            case "PA": case "proposer.command": return R.drawable.input_bot;
            case "Reader": return R.drawable.input_bookopen;
            case "Proposer": return R.drawable.input_brain;
            case "Policy": return R.drawable.input_shieldcheck;
            case "Approval": return R.drawable.input_userround;
            case "Error": return R.drawable.input_circlealert;
            default: return R.drawable.input_activity;
        }
    }

    static String date(String utc, boolean timeOnly) {
        try {
            return Instant.parse(utc.replace(' ','T')+"Z").atZone(ZoneId.systemDefault())
                .format(DateTimeFormatter.ofPattern(timeOnly?"HH:mm:ss":"d MMM · HH:mm"));
        } catch(DateTimeException invalid) { return utc; }
    }

    private LinearLayout line(LinearLayout parent) {
        LinearLayout row=new LinearLayout(app);
        row.setGravity(Gravity.CENTER_VERTICAL);
        parent.addView(row,new LinearLayout.LayoutParams(-1,-2));
        return row;
    }

    private LinearLayout column(LinearLayout parent) {
        LinearLayout box=new LinearLayout(app);
        box.setOrientation(LinearLayout.VERTICAL);
        parent.addView(box,new LinearLayout.LayoutParams(0,-2,1));
        return box;
    }

    private TextView text(LinearLayout parent,String value,int size,int color,boolean bold) {
        TextView v=app.label(parent,value,size,bold);
        v.setTextColor(color);
        v.setPadding(0,app.dp(2),0,app.dp(2));
        return v;
    }

    private void tint(View v,int color,int radius) {
        GradientDrawable bg=new GradientDrawable();
        bg.setColor((color & 0xffffff) | 0x20000000);
        bg.setCornerRadius(app.dp(radius));
        v.setBackground(bg);
    }

    private void glyph(LinearLayout parent,int resource,int color,boolean round) {
        ImageView image=new ImageView(app);
        image.setImageResource(resource);
        image.setColorFilter(color);
        image.setPadding(app.dp(7),app.dp(7),app.dp(7),app.dp(7));
        tint(image,color,round?16:9);
        parent.addView(image,app.dp(32),app.dp(32));
    }

    void events(JSONObject data,boolean home) throws JSONException {
        JSONObject page=home?null:data.optJSONObject("inputPage");
        JSONArray inputs=data.getJSONArray("inputs");
        String filter=home?"":app.inputFilter;
        if(!home) {
            java.util.Set<String> types=new java.util.LinkedHashSet<>();
            types.add("");
            if(page!=null) {
                filter=page.optString("topic");
                types.add(filter);
                JSONArray sources=page.getJSONArray("sources");
                for(int i=0;i<sources.length();i++) types.add(sources.getString(i));
                if(page.has("rows")) inputs=page.getJSONArray("rows");
            } else {
                for(int i=0;i<inputs.length();i++) types.add(inputs.getJSONObject(i).getString("topic"));
            }
            String[] topics=types.toArray(new String[0]);
            String[] labels=new String[topics.length];
            for(int i=0;i<labels.length;i++) labels[i]=name(topics[i]);
            LinearLayout header=line(list);
            text(header,"Event history",17,INK,true).setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
            TextView menu=text(header,name(filter)+"  ▾",14,INK,false);
            app.card(menu,PANEL);
            menu.setMaxWidth(app.dp(170));
            menu.setMinHeight(app.dp(48));
            menu.setGravity(Gravity.CENTER);
            int selected=java.util.Arrays.asList(topics).indexOf(filter);
            menu.setOnClickListener(v->new android.app.AlertDialog.Builder(app).setTitle("Filter inputs")
                .setSingleChoiceItems(labels,selected,(dialog,i)->{
                    dialog.dismiss();
                    app.filterInputs(topics[i],0);
                }).show());
            if(page!=null && page.has("before"))
                app.button(list,"↑  Latest inputs",()->app.filterInputs(page.optString("topic"),0));
        }
        int shown=0;
        for(int i=0;i<inputs.length() && (!home || shown<4);i++) {
            JSONObject event=inputs.getJSONObject(i);
            String topic=event.getString("topic");
            if(!filter.isEmpty() && !filter.equals(topic)) continue;
            if(shown++>0) {
                View divider=new View(app);
                divider.setBackgroundColor(LINE);
                list.addView(divider,-1,app.dp(1));
            }
            LinearLayout row=line(list);
            row.setPadding(0,app.dp(11),0,app.dp(11));
            glyph(row,icon(topic),event.optInt("result")==1?BLUE:PURPLE,false);
            LinearLayout body=column(row);
            body.setPadding(app.dp(10),0,app.dp(6),0);
            text(body,event.optInt("result")==1?"Tool result":name(topic),15,INK,true);
            if(!event.isNull("sourceName"))
                text(body,event.getString("sourceName"),13,DIM,false).setMaxLines(2);
            text(body,"#"+event.getLong("id")+" · "+date(event.getString("created"),false),12,DIM,false);
            String state=event.optString("outcome",event.isNull("action")?event.getString("state"):event.getString("action"));
            String label=state.replace('_',' ');
            int color=DIM;
            switch(state) {
                case "failed": label="Error"; color=RED; break;
                case "uncertain": case "blocked": color=RED; break;
                case "pending": label="Pending review"; color=AMBER; break;
                case "disclosure": label="Review disclosure"; color=AMBER; break;
                case "agent": label="In progress"; color=BLUE; break;
                case "waiting": color=AMBER; break;
                case "no_action_needed": case "done": case "executed": color=GREEN; break;
            }
            TextView tag=text(row,Character.toUpperCase(label.charAt(0))+label.substring(1),12,color,true);
            tag.setMaxWidth(app.dp(112));
            tag.setPadding(app.dp(8),app.dp(4),app.dp(8),app.dp(4));
            tint(tag,color,9);
            text(row,"  ›",19,DIM,false);
            row.setOnClickListener(v->app.inspect(event.optLong("id")));
        }
        if(shown==0) text(list,"No matching inputs yet.",15,DIM,false);
        if(page!=null && page.optBoolean("more") && inputs.length()>0) {
            long before=inputs.getJSONObject(inputs.length()-1).getLong("id");
            app.button(list,"Older inputs  ↓",()->app.filterInputs(page.optString("topic"),before));
        }
    }

    static int tone(String role) {
        switch(role) {
            case "Reader": return BLUE;
            case "Proposer": return PURPLE;
            case "Policy": return GREEN;
            case "Approval": return AMBER;
            case "Error": return RED;
            default: return 0xffb6c5dc;
        }
    }

    LinearLayout step(String role,boolean warning,boolean last) {
        LinearLayout row=line(list);
        row.setGravity(Gravity.TOP);
        LinearLayout rail=new LinearLayout(app);
        rail.setOrientation(LinearLayout.VERTICAL);
        rail.setGravity(Gravity.CENTER_HORIZONTAL);
        row.addView(rail,app.dp(32),-1);
        int symbol=icon(role);
        glyph(rail,warning?R.drawable.input_circlealert:
            symbol==R.drawable.input_activity?R.drawable.input_circlecheck:symbol,warning?AMBER:tone(role),true);
        if(!last) {
            View connector=new View(app);
            connector.setBackgroundColor(0xff444551);
            LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(app.dp(1),0,1);
            params.setMargins(0,app.dp(3),0,app.dp(3));
            rail.addView(connector,params);
        }
        LinearLayout body=column(row);
        body.setPadding(app.dp(12),0,0,app.dp(16));
        return body;
    }
}
