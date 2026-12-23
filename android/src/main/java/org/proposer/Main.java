package org.proposer;

import android.app.Activity;
import com.google.zxing.integration.android.IntentIntegrator;
import android.content.*;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.security.SecureRandom;
import java.util.concurrent.*;

public class Main extends Activity {
    static { System.loadLibrary("proposer_link"); }
    static native String exchange(Context context, String seed, String host, String body);
    static final int INK=0xfff0eff6, ACCENT=0xffb9a5ff, PAPER=0xff121318, PANEL=0xff1b1c23,
        LINE=0xff303139, DIM=0xffa1a2b2;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private SharedPreferences prefs;
    private String seed, host;
    private JSONObject current, workspace;
    private final java.util.ArrayDeque<JSONObject> history = new java.util.ArrayDeque<>();
    private int workspaceY;
    String inputFilter = "";
    private String tab = "Overview";
    private final java.util.Map<String,String> drafts = new java.util.HashMap<>();
    private LinearLayout root, list;
    private TextView status;
    private ScrollView scroll;
    private EditText draft;
    private boolean busy, visible, refreshing;
    private String rendered;
    private boolean chatRunning;
    private long queueTarget;
    private boolean steerable;
    private TextView sendButton;
    private void chatControls(JSONObject data) {
        queueTarget=data.optLong("queueTarget",0);
        steerable=queueTarget>0 && data.optBoolean("steerable");
        if(sendButton==null || draft==null)return;
        sendButton.setContentDescription(steerable?"Send after yield. Hold for send options":
            queueTarget>0?"Send after yield":"Send");
        draft.setHint(steerable?"After yield · hold ↑ for options":
            queueTarget>0?"Message after yield":data.has("source")?"Add context…":"Message PA");
    }
    private final java.util.Map<String,Boolean> folds=new java.util.HashMap<>();
    private void followChat(JSONObject data){
        chatRunning=data.optBoolean("active");
        chatControls(data);
        if(chatRunning && visible){
            root.removeCallbacks(tick);
            root.postDelayed(tick,350);
        }
    }
    private int generation;
    private final Runnable tick = new Runnable() {
        public void run() {
            if (!visible) return;
            root.postDelayed(this, chatRunning ? 350 : current!=null && current.has("thread") ? 5000 : 30000);
            if (busy || refreshing || current == null) return;
            int version = generation;
            JSONObject request = current;
            refreshing = true;
            String target = host;
            worker.execute(() -> {
                String result = exchange(Main.this, seed, target, request.toString());
                runOnUiThread(() -> {
                    refreshing = false;
                    if (!visible || version != generation) return;
                    try {
                        JSONObject data = new JSONObject(result == null ? "" : result);
                        if (data.has("error")) throw new JSONException("Offline");
                        if (!result.equals(rendered)) {
                            int y = scroll.getScrollY();
                            boolean follow = data.has("thread") && !scroll.canScrollVertically(1);
                            if (data.optBoolean("closed")) {
                                open("Inbox");
                                return;
                            }
                            if (data.has("tasks")) workspace = data;
                            if (data.has("history")) {
                                history.pop();
                                history.push(data);
                            }
                            followChat(data);
                            list.removeAllViews();
                            renderList(data);
                            rendered = result;
                            ScrollView view = scroll;
                            view.post(() -> view.scrollTo(0, follow ? list.getHeight() : y));
                        }
                        status.setText("PROPOSER   /   WORKSPACE");
                    } catch (JSONException error) {
                        status.setText("Refresh failed. Retrying automatically.");
                    }
                });
            });
        }
    };

    @Override protected void onResume() {
        super.onResume();
        visible = true;
        root.post(tick);
        if (current != null) startAlerts();
    }
    @Override protected void onPause() {
        visible = false;
        root.removeCallbacks(tick);
        super.onPause();
    }
    private void startAlerts() {
        if (!visible || !prefs.getBoolean("alerts", false)) return;
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 9);
            return;
        }
        startForegroundService(new Intent(this, Updates.class));
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != 9) return;
        if (results.length > 0 && results[0] == 0) startAlerts();
        else {
            prefs.edit().putBoolean("alerts", false).apply();
            Toast.makeText(this,"Notifications off. Enable them in Android settings.",Toast.LENGTH_LONG).show();
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        prefs=getSharedPreferences("link",MODE_PRIVATE);
        seed=prefs.getString("key",null);
        if(seed==null) {
            byte[] bytes=new byte[32];
            new SecureRandom().nextBytes(bytes);
            StringBuilder key=new StringBuilder();
            for(byte b:bytes) key.append(String.format(java.util.Locale.ROOT,"%02x",b));
            seed=key.toString();
            prefs.edit().putString("key",seed).apply();
        }
        host=prefs.getString("mac","");
        root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(PAPER);
        root.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(dp(14),insets.getSystemWindowInsetTop()+dp(4),dp(14),insets.getSystemWindowInsetBottom()+dp(8));
            return insets;
        });
        setContentView(root);
        String thread = getIntent().getStringExtra("thread");
        if (host.isEmpty()) pair();
        else if (getIntent().getBooleanExtra("inbox",false)) openInboxWhenIdle(getIntent());
        else if (thread != null) load("Chat", request("read","thread",thread));
        else open(getIntent().getBooleanExtra("tasks",false) ? "To-do" : "Overview");
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (!intent.getBooleanExtra("inbox",false) || host.isEmpty()) return;
        // Keep the current operation single-shot, then fetch the latest Inbox.
        openInboxWhenIdle(intent);
    }

    private void openInboxWhenIdle(Intent intent) {
        if (isDestroyed() || isFinishing() || host.isEmpty()) return;
        if (busy) {
            root.postDelayed(() -> openInboxWhenIdle(intent),250);
            return;
        }
        // Main is exported. An intent can select a preview, never submit a decision.
        String ref = intent.getStringExtra("review");
        if (host.equals(intent.getStringExtra("mac")) && ref != null && ref.matches("[a-f0-9]{64}")) {
            shortcutRef = ref;
            shortcutChoice = intent.getStringExtra("choice");
            review(ref);
        } else load("Inbox",request("workspace"));
    }

    private String shortcutRef, shortcutChoice;

    String shortcutFor(String ref) {
        return ref.equals(shortcutRef) ? shortcutChoice : "";
    }

    int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    TextView label(LinearLayout parent,String value,int size,boolean bold){
        TextView v=new TextView(this);
        v.setText(value);
        v.setTextColor(INK);
        v.setTextSize(size);
        if(bold) v.setTypeface(Typeface.DEFAULT_BOLD);
        v.setPadding(0,dp(8),0,dp(8));
        parent.addView(v);
        return v;
    }
    void card(View v,int color){
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(12));
        if(color==PANEL) bg.setStroke(dp(1),LINE);
        v.setBackground(bg);
        v.setPadding(dp(14),dp(12),dp(14),dp(12));
        ((LinearLayout.LayoutParams)v.getLayoutParams()).setMargins(dp(2),dp(3),dp(2),dp(3));
    }
    private LinearLayout row(){
        LinearLayout r=new LinearLayout(this);
        r.setGravity(Gravity.CENTER_VERTICAL);
        root.addView(r);
        return r;
    }
    TextView button(LinearLayout parent,String name,Runnable action){
        TextView v=label(parent,name,15,true);
        if(parent.getOrientation()==LinearLayout.HORIZONTAL)
            v.setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
        v.setGravity(Gravity.CENTER);
        v.setMinHeight(dp(48));
        card(v,ACCENT);
        v.setTextColor(PAPER);
        v.setOnClickListener(view->{if(!busy)action.run();});
        return v;
    }
    private void page(String heading){
        root.removeAllViews();
        LinearLayout bar=row();
        status=label(bar,host.isEmpty()?"PROPOSER   /   SETUP":"PROPOSER   /   WORKSPACE",12,true);
        status.setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
        status.setTextColor(ACCENT);
        if (!host.isEmpty()) {
            action(bar,"↻","Refresh",this::refresh);
            action(bar,"⋮","Connection settings",this::settings);
        }
        label(root,heading,25,true).setMaxLines(2);
        scroll=new ScrollView(this);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        list=new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(list);
    }
    private void pair(){
        generation++;
        current = null;
        workspace = null;
        history.clear();
        page("Connect your Mac");
        label(list,"On your Mac, open Settings → Devices → Add device. Scan the code or choose a photo of it.",16,false);
        button(list,"Scan QR code",()->new IntentIntegrator(this)
            .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
            .setPrompt("Scan the code on your Mac").setBeepEnabled(false).initiateScan());
        button(list,"Choose QR photo",()->startActivityForResult(
            new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"),31));
        label(list,"Manual pairing",17,true);
        String id=exchange(this,seed,"","");
        TextView value=label(list,id,15,false);
        card(value,PANEL);
        value.setTextIsSelectable(true);
        button(list,"Copy phone ID",()->{
            ClipboardManager clipboard=getSystemService(ClipboardManager.class);
            clipboard.setPrimaryClip(ClipData.newPlainText("Phone ID",id));
        });
        label(list,"Quit Proposer on the Mac. In the Proposer folder, run the command below with your phone ID. Paste the Mac ID it prints here.",16,false);
        label(list,"npm run daemon -- <phone ID>",15,true);
        EditText input=new EditText(this);
        input.setHint("Mac ID");
        input.setText(host);
        input.setSingleLine(true);
        list.addView(input);
        button(list,"Connect",()->{
            String idText=input.getText().toString().trim();
            if(!idText.matches("[0-9a-f]{64}")){input.setError("Enter the 64-character Mac ID");return;}
            host=idText;
            open("Overview");
        });
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (result != RESULT_OK || data == null) return;
        if (code == 31 && data.getData() != null) {
            busy = true;
            status.setText("Reading photo…");
            worker.execute(() -> {
                String decoded;
                try { decoded = PairPhoto.read(getContentResolver(), data.getData()); }
                catch (Exception error) { decoded = ""; }
                String qr = decoded;
                runOnUiThread(() -> { if (!isDestroyed()) { busy = false; pairCode(qr); } });
            });
        } else {
            com.google.zxing.integration.android.IntentResult scan = IntentIntegrator.parseActivityResult(code, result, data);
            if (scan != null) pairCode(scan.getContents());
        }
    }

    private void pairCode(String code) {
        if (code == null || !code.matches("proposer:1:[a-f0-9]{64}:[a-f0-9]{48}")) {
            status.setText("Could not read a Proposer code. Try another photo.");
            return;
        }
        String[] parts = code.split(":");
        String fingerprint = exchange(this, seed, "", "").substring(0,12);
        new android.app.AlertDialog.Builder(this)
            .setTitle("Pair with your Mac?")
            .setMessage("Use only a code you generated in Proposer. Confirm this phone ID on the Mac before the code expires.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Pair", (dialog, which) -> {
                busy = true;
                status.setText("Confirm on your Mac • " + fingerprint);
                worker.execute(() -> {
                    String id = exchange(this, seed, parts[2], parts[3]);
                    runOnUiThread(() -> {
                        if (isDestroyed()) return;
                        busy = false;
                        if (id == null || !id.matches("[a-f0-9]{64}")) {
                            status.setText("Pairing failed. Generate a fresh code on your Mac.");
                            return;
                        }
                        host = id;
                        open("Overview");
                    });
                });
            }).show();
    }

    private TextView action(LinearLayout bar,String glyph,String description,Runnable run) {
        TextView v=label(bar,glyph,24,false);
        v.setContentDescription(description);
        v.setGravity(Gravity.CENTER);
        v.setLayoutParams(new LinearLayout.LayoutParams(dp(44),dp(48)));
        if(description.equals("Send")){
            GradientDrawable circle=new GradientDrawable();
            circle.setShape(GradientDrawable.OVAL);
            circle.setColor(ACCENT);
            v.setBackground(circle);
            v.setTextColor(PAPER);
            v.setPadding(0,0,0,0);
            v.setLayoutParams(new LinearLayout.LayoutParams(dp(42),dp(42)));
        }
        v.setOnClickListener(view->{if(!busy)run.run();});
        return v;
    }

    private void settings() {
        boolean alerts=prefs.getBoolean("alerts",false);
        new android.app.AlertDialog.Builder(this).setTitle("Mac connection")
            .setItems(new String[]{(alerts?"Disable":"Enable")+" Inbox, task and PA notifications","Change Mac…"},
                (dialog,i)->{
                    if(i==0){
                        prefs.edit().putBoolean("alerts",!alerts).apply();
                        if(alerts) stopService(new Intent(this,Updates.class)); else startAlerts();
                    } else {
                        rememberDraft();
                        host="";
                        pair();
                    }
                }).show();
    }

    private JSONObject request(String op,String... fields) {
        try {
            JSONObject data=new JSONObject().put("op",op);
            if(op.equals("read") || op.equals("new") || op.equals("send") || op.equals("queue") || op.equals("steer") || op.equals("moveQueued") || op.equals("cancelQueued"))data.put("progress",true).put("inlineReviews",true);
            for(int i=0;i<fields.length;i+=2) data.put(fields[i],fields[i+1]);
            return data;
        } catch(JSONException impossible){throw new IllegalStateException(impossible);}
    }

    private void rememberDraft() {
        if(draft!=null && current!=null) drafts.put(current.optString("thread"),draft.getText().toString());
        draft=null;
    }

    void open(String name) {
        if(busy)return;
        if(name.equals("Memory") && workspace!=null && workspace.optBoolean("limited")){
            Toast.makeText(this,"Enable workspace access in Devices on your Mac.",Toast.LENGTH_LONG).show();
            return;
        }
        if(name.equals("Chat")) load(name,request("threads"));
        else if(name.equals("Memory")) files("@memory");
        else if(workspace!=null && "workspace".equals(current.optString("op"))) {
            generation++;
            tab=name;
            try { display(workspace); } catch(JSONException error) { refresh(); }
        } else load(name,request("workspace"));
    }

    void files(String project) {
        load(project.equals("@memory")?"Memory":"Projects",request("documents","project",project));
    }

    void document(String project,String file) {
        load(tab,request("documents","project",project,"file",file));
    }

    private void eventRequest(String op,long id) {
        if(busy)return;
        JSONObject query=request(op);
        try { query.put("id",id); }
        catch(JSONException impossible){throw new IllegalStateException(impossible);}
        load(tab.equals("Chat") && op.equals("history")?"Inputs":tab,query);
    }

    void review(String ref) {
        load("Inbox", request("preview","ref",ref));
    }

    void decideInChat(View card, String ref, String action) {
        if(!card.isAttachedToWindow() || current==null || !"read".equals(current.optString("op")))return;
        load("Chat",request("decide","ref",ref,"action",action));
    }

    void decide(String ref, String action) {
        if(current == null || !ref.equals(current.optString("ref")) || !"preview".equals(current.optString("op"))) return;
        load("Inbox", request("decide","ref",ref,"action",action));
    }

    private String outcome(String result) {
        switch(result) {
            case "executed": return "Completed";
            case "shared": return "Sharing approved";
            case "queued": return "Approved for this call";
            case "rejected": return "Rejected";
            case "stale": return "This request is no longer available for approval.";
            case "conflict": return "File changed. Nothing written.";
            case "blocked": return "Blocked by current permissions.";
            case "failed": return "Action failed. Check Inputs.";
            case "uncertain": return "Delivery uncertain. Check the destination before trying again.";
            default: return "Request closed or replaced. Check Inbox.";
        }
    }

    void original(long id) {
        eventRequest("original",id);
    }

    void inspect(long id) {
        eventRequest("history",id);
    }

    void acknowledge(String command,long id) {
        eventRequest(command,id);
    }

    void openThread(String id) {
        load("Chat",request("read","thread",id));
    }

    private JSONObject inputsRequest(JSONObject page) {
        JSONObject query=request("workspace","topic",page.optString("topic"));
        try { if(page.has("before")) query.put("before",page.getLong("before")); }
        catch(JSONException invalid){throw new IllegalStateException(invalid);}
        return query;
    }

    void filterInputs(String type,long before) {
        if(busy)return;
        inputFilter=type;
        if(workspace==null || !workspace.has("inputPage")){open("Inputs");return;}
        JSONObject query=request("workspace","topic",type);
        try { if(before>0) query.put("before",before); }
        catch(JSONException invalid){throw new IllegalStateException(invalid);}
        load("Inputs",query);
    }

    private void refresh() {
        if(current==null) open("Overview");
        else load(tab,current);
    }

    private void load(String destination,JSONObject query) {
        if(busy)return;
        generation++;
        busy=true;
        String op=query.optString("op");
        if (!op.equals("preview") || !query.optString("ref").equals(shortcutRef)) shortcutRef=null;
        boolean sending=op.equals("send");
        boolean waiting=op.equals("queue") || op.equals("steer");
        boolean deciding=op.equals("decide");
        String target=host;
        if(status==null)page(destination);
        status.setText(deciding?"Sending decision…":sending?"PA is thinking…":"Connecting…");
        if(draft!=null) draft.setEnabled(false);
        if(sending){
            message("You",query.optString("text"));
            label(list,"PA is thinking…",15,false).setTextColor(ACCENT);
            bottom();
        }
        worker.execute(()->{
            String result=exchange(this,seed,target,query.toString());
            runOnUiThread(()->{
                if(isDestroyed())return;
                busy=false;
                if(draft!=null)draft.setEnabled(true);
                try{
                    JSONObject data=new JSONObject(result==null?"":result);
                    if(data.has("error"))throw new JSONException("Unavailable");
                    // Keep untrusted originals out of navigation history and automatic refresh.
                    if(op.equals("original")) {
                        status.setText("PROPOSER   /   WORKSPACE");
                        if(visible) new Workspace(this,list).original(data.getJSONArray("original"));
                        return;
                    }
                    if(deciding || data.optBoolean("closed")) {
                        Toast.makeText(this,outcome(data.optString("decision")),Toast.LENGTH_LONG).show();
                        workspace=null;
                        list.removeAllViews();
                        if(deciding && destination.equals("Chat")){
                            rememberDraft();
                            rendered=null;
                            load("Chat",current);
                            return;
                        }
                        current=request("workspace");
                        load("Inbox",current);
                        return;
                    }
                    if(sending || waiting) drafts.remove(query.optString("thread"));
                    else rememberDraft();
                    if(!target.equals(prefs.getString("mac",""))){
                        stopService(new Intent(this,Updates.class));
                        drafts.clear();
                        workspace=null;
                    }
                    prefs.edit().putString("mac",target).apply();
                    if(!prefs.contains("alerts"))prefs.edit().putBoolean("alerts",true).apply();
                    startAlerts();
                    boolean acknowledged=op.equals("readMessage") || op.equals("dismissMessage") || op.equals("dismissTile");
                    if(data.has("history")){
                        if(history.isEmpty())workspaceY=scroll.getScrollY();
                        else if(current.optLong("id")==query.optLong("id"))history.pop();
                        if(history.size()==12)history.removeLast();
                        history.push(data);
                    }else history.clear();
                    // Never replay an action on refresh or resume.
                    current=data.has("tasks")?(op.equals("workspace")?query:request("workspace")):
                        data.has("thread")?request("read","thread",data.getString("thread")):query;
                    tab=destination;
                    rendered=result;
                    if(data.has("tasks"))workspace=data;
                    if(!data.has("thread") || !data.optString("thread").equals(query.optString("thread")))folds.clear();
                    followChat(data);
                    display(data);
                    if(acknowledged){
                        restoreScroll(workspaceY);
                        Toast.makeText(this,op.equals("readMessage")?"Marked as read":
                            op.equals("dismissMessage")?"Notification dismissed":"Widget dismissed",Toast.LENGTH_SHORT).show();
                    }
                }catch(JSONException error){
                    if(deciding) {
                        current=request("workspace");
                        workspace=null;
                        list.removeAllViews();
                        label(list,"Decision unconfirmed. Check Inbox and the destination before trying again.",16,false);
                        button(list,"Refresh Inbox",this::refresh);
                        status.setText("Connection interrupted");
                        return;
                    }
                    if(sending && list.getChildCount()>=2) list.removeViews(list.getChildCount()-2,2);
                    if(current==null && !prefs.getString("mac","").equals(target))host="";
                    status.setText(op.equals("moveQueued")?"Move unconfirmed. Refresh the chat.":op.equals("cancelQueued")?"Cancellation unconfirmed. Refresh the chat.":sending || waiting?"Delivery uncertain. Refresh before retrying.":"Unavailable. Check the Mac and retry.");
                    if(current==null && !host.isEmpty()){
                        list.removeAllViews();
                        label(list,"Keep Proposer open on your Mac and check your connection.",16,false);
                        button(list,"Retry",this::refresh);
                    }
                }
            });
        });
    }

    private void restoreScroll(int y) {
        ScrollView view=scroll;
        view.post(()->view.scrollTo(0,y));
    }

    void leaveHistory() {
        if(busy || history.isEmpty())return;
        generation++;
        history.pop();
        JSONObject previous=history.isEmpty()?workspace:history.peek();
        if(previous==null){load(tab,request("workspace"));return;}
        current=request(history.isEmpty()?"workspace":"history");
        try{
            if(!history.isEmpty())current.put("id",previous.getJSONObject("history").getLong("id"));
            else if(tab.equals("Inputs") && previous.has("inputPage"))current=inputsRequest(previous.getJSONObject("inputPage"));
            rendered=previous.toString();
            display(previous);
            if(history.isEmpty())restoreScroll(workspaceY);
        }catch(JSONException error){open("Overview");}
    }

    private void bottom() {
        ScrollView view=scroll;
        view.post(()->view.fullScroll(View.FOCUS_DOWN));
    }

    private void submitChat(String thread,String op){
        if(chatRunning && queueTarget==0 && !thread.startsWith("source/")){
            Toast.makeText(this,"Wait for the current reply",Toast.LENGTH_SHORT).show();
            return;
        }
        String text=draft.getText().toString().trim();
        if(text.isEmpty() || text.length()>8000){draft.setError("Enter 1–8000 characters");return;}
        JSONObject query=request(op,"thread",thread,"text",text);
        try {if(!op.equals("send"))query.put("id",queueTarget);}
        catch(JSONException impossible){throw new IllegalStateException(impossible);}
        load("Chat",query);
    }

    private boolean chooseDelivery(View anchor,String thread){
        if(busy || queueTarget==0)return true;
        // Refresh can advance the conversation while the menu is open.
        long target=queueTarget;
        PopupMenu menu=new PopupMenu(this,anchor);
        MenuItem steer=menu.getMenu().add("Steer").setEnabled(steerable);
        menu.getMenu().add("After yield");
        menu.setOnMenuItemClickListener(item->{
            if(anchor!=sendButton || busy)return true;
            if(target!=queueTarget || (item==steer && !steerable)){
                Toast.makeText(this,"The turn changed. Your draft is still here.",Toast.LENGTH_SHORT).show();
                return true;
            }
            submitChat(thread,item==steer?"steer":"queue");
            return true;
        });
        menu.show();
        return true;
    }

    private void waitingMessages(JSONObject data,String field,String heading)throws JSONException{
        JSONArray pending=data.optJSONArray(field);
        if(pending==null || pending.length()==0)return;
        label(list,heading+" · "+pending.length(),14,true).setTextColor(ACCENT);
        for(int i=0;i<pending.length();i++){
            JSONObject item=pending.getJSONObject(i);
            LinearLayout line=new LinearLayout(this);
            line.setGravity(Gravity.CENTER_VERTICAL);
            list.addView(line);
            String text=(i+1)+". "+item.getString("text");
            TextView preview=label(line,text,15,false);
            preview.setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
            boolean steering=item.has("steerId");
            JSONObject move=request("moveQueued","thread",data.getString("thread"))
                .put("id",item.getLong("id")).put("target",data.getLong("queueTarget"));
            JSONObject cancel=request("cancelQueued","thread",data.getString("thread")).put("id",item.getLong("id"));
            if(steering){
                move.put("steerId",item.getString("steerId"));
                cancel.put("steerId",item.getString("steerId"));
            }
            TextView arrow=action(line,steering?"↓":"↑","Move message "+(i+1)+" to "+
                (steering?"After yield":"Steering"),()->load("Chat",move));
            if(!steering && !data.optBoolean("steerable")){
                arrow.setEnabled(false);
                arrow.setAlpha(0.35f);
            }
            action(line,"×","Cancel "+heading+" message "+(i+1),()->load("Chat",cancel));
        }
    }

    private void display(JSONObject data)throws JSONException{
        draft=null;
        sendButton=null;
        String heading=data.optString("title",tab);
        if(data.has("history"))heading="Input #"+data.getJSONObject("history").getLong("id");
        if(data.has("project"))heading=projectName(data.getString("project"));
        page(heading);
        renderList(data);
        if(data.has("thread")){
            String id=data.getString("thread");
            LinearLayout compose=row();
            card(compose,PANEL);
            draft=new EditText(this);
            draft.setMaxLines(4);
            draft.setTextSize(16);
            draft.setBackground(null);
            draft.setHintTextColor(DIM);
            draft.setTextColor(INK);
            draft.setText(drafts.get(id));
            draft.setSelection(draft.length());
            compose.addView(draft,new LinearLayout.LayoutParams(0,-2,1));
            sendButton=action(compose,"↑","Send",()->
                submitChat(id,queueTarget>0?"queue":"send"));
            sendButton.setOnLongClickListener(view->chooseDelivery(view,id));
            chatControls(data);
            bottom();
        }
        LinearLayout nav=row();
        String[] names={"Overview","Inbox","To-do","Chat","More"};
        int[] icons={R.drawable.nav_overview,R.drawable.nav_inbox,R.drawable.nav_tasks,
            R.drawable.nav_chat,R.drawable.nav_more};
        for(int i=0;i<names.length;i++){
            String name=names[i];
            boolean more=name.equals("More");
            boolean selected=more?java.util.Arrays.asList("Projects","Inputs","Memory").contains(tab):name.equals(tab);
            TextView v=label(nav,name,12,selected);
            v.setPadding(0,dp(9),0,dp(4));
            v.setLayoutParams(new LinearLayout.LayoutParams(0,dp(62),name.equals("Overview")?1.35f:1));
            v.setGravity(Gravity.CENTER);
            v.setTextColor(selected?ACCENT:DIM);
            android.graphics.drawable.Drawable icon=getDrawable(icons[i]).mutate();
            icon.setTint(v.getCurrentTextColor());
            v.setCompoundDrawablesWithIntrinsicBounds(null,icon,null,null);
            v.setCompoundDrawablePadding(dp(4));
            v.setSelected(selected);
            v.setOnClickListener(view->{
                if(busy)return;
                if(more){
                    String[] pages={"Projects","Memory","Inputs"};
                    new android.app.AlertDialog.Builder(this).setTitle("Workspace")
                        .setItems(pages,(dialog,index)->open(pages[index])).show();
                }else open(name);
            });
        }
    }

    @Override public void onBackPressed(){
        if(busy)return;
        if(!history.isEmpty()){leaveHistory();return;}
        if(current==null && !prefs.getString("mac","").isEmpty() && host.isEmpty()){
            host=prefs.getString("mac","");
            workspace=null;
            status=null;
            open("Overview");
        }else if(current!=null && current.has("ref"))open("Inbox");
        else if(current!=null && current.has("file"))files(current.optString("project"));
        else if(current!=null && current.optString("thread").startsWith("source/"))inspect(Long.parseLong(current.optString("thread").substring(7)));
        else if(current!=null && current.has("thread"))open("Chat");
        else if(current!=null && tab.equals("Projects") && current.has("project"))open("Projects");
        else if(!tab.equals("Overview") && current!=null)open("Overview");
        else super.onBackPressed();
    }

    String projectName(String id){
        if(id.equals("@memory"))return "Personal memory";
        JSONArray projects=workspace==null?null:workspace.optJSONArray("projects");
        if(projects!=null)for(int i=0;i<projects.length();i++){
            JSONObject p=projects.optJSONObject(i);
            if(id.equals(p.optString("id")))return p.optString("name");
        }
        return id;
    }

    private void renderList(JSONObject data) throws JSONException {
        if(data.has("messages")){
            JSONArray messages=data.getJSONArray("messages");
            if(data.has("source")){
                long source=data.getLong("source");
                button(list,"View input #"+source,()->inspect(source));
                if(messages.length()==0)label(list,"Add context or ask about this input.",16,false);
            }else if(messages.length()==0)label(list,"Ask your PA a question or try “tasks”.",16,false);
            for(int i=0;i<messages.length();i++){
                JSONObject m=messages.getJSONObject(i);
                String role=m.getString("role");
                if(m.has("preview")){
                    JSONObject preview=m.getJSONObject("preview");
                    LinearLayout body=fold(list,"review/"+preview.getString("ref"),m.getString("text"),false);
                    new Workspace(this,body).review(preview,true);
                    continue;
                }
                if(role.equals("Work")){
                    work(m);
                    continue;
                }
                if(role.startsWith("Tool")){
                    disclosure(m.getString("text"),m.optString("detail"));
                    continue;
                }
                message(role,m.getString("text"));
                timing(list,m);
                if(m.has("thinking"))disclosure("Thinking points",m.getString("thinking"));
            }
            waitingMessages(data,"steering","Steering");
            waitingMessages(data,"queued","After yield");
        }else if(data.has("threads")){
            button(list,"＋  New chat",()->load("Chat",request("new")));
            JSONArray chats=data.getJSONArray("threads");
            for(int i=0;i<chats.length();i++){
                JSONObject chat=chats.getJSONObject(i);
                TextView v=label(list,chat.getString("title"),16,true);
                card(v,PANEL);
                v.setOnClickListener(view->load("Chat",request("read","thread",chat.optString("id"))));
            }
        }else new Workspace(this,list).render(tab,data);
    }

    private void message(String role,String text){
        boolean me=role.equals("You");
        TextView bubble=label(list,text,16,false);
        bubble.setLineSpacing(dp(3),1);
        if(me){
            bubble.setLayoutParams(new LinearLayout.LayoutParams(-2,-2));
            LinearLayout.LayoutParams lp=(LinearLayout.LayoutParams)bubble.getLayoutParams();
            lp.gravity=Gravity.END;
            card(bubble,0xff222331);
            lp.leftMargin=dp(44);
        }else bubble.setTextColor(role.equals("Action")?ACCENT:0xffd8e1ed);
        bubble.setTextIsSelectable(true);
    }

    LinearLayout fold(LinearLayout parent,String key,String title,boolean expanded){
        return fold(parent,key,title,expanded,0);
    }

    private LinearLayout fold(LinearLayout parent,String key,String title,boolean expanded,int icon){
        boolean open=folds.getOrDefault(key,expanded);
        TextView toggle=label(parent,(open?"▾  ":"▸  ")+title,14,true);
        if(icon!=0){
            android.graphics.drawable.Drawable mark=getDrawable(icon).mutate();
            mark.setBounds(0,0,dp(17),dp(17));
            mark.setTint(DIM);
            toggle.setCompoundDrawables(mark,null,null,null);
            toggle.setCompoundDrawablePadding(dp(5));
            toggle.setSingleLine(true);
            toggle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        }
        toggle.setTextColor(DIM);
        toggle.setMinHeight(dp(44));
        toggle.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(12),0,0,0);
        parent.addView(body);
        body.setVisibility(open?View.VISIBLE:View.GONE);
        toggle.setOnClickListener(v->{
            boolean show=body.getVisibility()==View.GONE;
            folds.put(key,show);
            body.setVisibility(show?View.VISIBLE:View.GONE);
            toggle.setText((show?"▾  ":"▸  ")+title);
        });
        return body;
    }

    private void timing(LinearLayout parent,JSONObject m){
        if(m.has("ms")){
            double ms=m.optDouble("ms"), first=m.optDouble("ttft",0);
            String stats=m.optString("model","PA")+"  ·  "+(ms<1000?(int)ms+" ms":String.format(java.util.Locale.getDefault(),"%.1f s",ms/1000));
            if(first>0 && m.has("in"))stats+=String.format(java.util.Locale.getDefault(),"  ↑ %.1f t/s",1000*m.optDouble("in")/first);
            if(ms>first && m.has("out"))stats+=String.format(java.util.Locale.getDefault(),"  ↓ %.1f t/s",1000*m.optDouble("out")/(ms-first));
            label(parent,stats,13,false).setTextColor(DIM);
        }
    }

    private void work(JSONObject message)throws JSONException{
        boolean active=message.getBoolean("active");
        String key=message.getString("id")+(active?"/live":"/done");
        LinearLayout log=fold(list,key,message.getString("text"),active);
        JSONArray items=message.getJSONArray("items");
        for(int i=0;i<items.length();i++){
            JSONObject item=items.getJSONObject(i);
            if(item.has("status")){
                label(log,"Action · "+item.getString("status"),14,false).setTextColor(DIM);
            }else if(item.has("point")){
                label(log,item.getString("point"),15,false).setTextIsSelectable(true);
            }else if(item.has("detail")){
                boolean streaming=item.optBoolean("streaming");
                LinearLayout nested=fold(log,key+"/thought/"+item.optString("key",String.valueOf(i))+"/"+streaming,
                    streaming?"Thinking…":"Thinking details",streaming);
                TextView text=label(nested,item.getString("detail"),14,false);
                text.setTextColor(DIM);
                text.setTypeface(Typeface.DEFAULT,Typeface.ITALIC);
                text.setTextIsSelectable(true);
            }else{
                String tool=item.getString("tool");
                String why=item.optString("reason",item.optString("result"));
                String title=tool+(why.isEmpty()?"":"   "+why);
                if(!item.has("input") && !item.has("reason")){
                    label(log,title,14,true).setTextColor(DIM);
                    continue;
                }
                int icon;
                switch(item.optString("group")){
                    case "workspace":
                    case "watcher": icon=R.drawable.tool_folder_open; break;
                    case "mail": icon=R.drawable.tool_mail; break;
                    case "calendar": icon=R.drawable.tool_calendar_days; break;
                    default: icon=R.drawable.tool_box;
                }
                LinearLayout nested=fold(log,key+"/tool/"+i,title,false,icon);
                if(item.has("result"))label(nested,item.getString("result"),14,false).setTextColor(DIM);
                if(item.has("reason"))label(nested,item.getString("reason"),14,false).setTextIsSelectable(true);
                if(item.has("input")){
                    TextView input=label(nested,item.getString("input"),13,false);
                    input.setTypeface(Typeface.MONOSPACE);
                    input.setTextIsSelectable(true);
                    card(input,PANEL);
                }
            }
        }
        timing(log,message);
    }

    private void disclosure(String title,String detail){
        LinearLayout body=fold(list,"legacy/"+list.getChildCount(),title,false);
        label(body,detail,14,false).setTextIsSelectable(true);
    }

    @Override protected void onDestroy(){worker.shutdown();super.onDestroy();}
}
