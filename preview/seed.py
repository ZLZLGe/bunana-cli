"""Add synthetic routes exclusively to the two-user local QA database."""
import json
import pathlib
import sqlite3
import sys

db = pathlib.Path(sys.argv[1]).resolve()
if db.name != "gateway.db" or not any(part.startswith("cli-backend-preview-") for part in db.parts):
    raise SystemExit("Use the isolated CLI preview database")
conn = sqlite3.connect(f"file:{db}?mode=rw", uri=True)
with conn:
    users = {r[0] for r in conn.execute("select username from users")}
    if users != {"preview","previewroot"}:
        raise SystemExit("The fixture requires only the two local QA accounts")
    if conn.execute("select count(*) from channels where name not like 'BuNaNa CLI fixture %'").fetchone()[0]:
        raise SystemExit("Unexpected upstreams in this database")
    configs = [(14,"claude-sonnet-4-5",["default","vip"]),
               (60,"gpt-5-codex",["default","vip","cli-alt"]),
               (24,"gemini-2.5-flash",["default","vip"]),
               (1,"preview-chat",["default","vip"])]
    for kind,model,groups in configs:
        name = "BuNaNa CLI fixture " + model
        row = conn.execute("select id from channels where name=?",(name,)).fetchone()
        if row:
            cid = row[0]
        else:
            cid = conn.execute("insert into channels (type,key,name,status,models,`group`,base_url,auto_ban,channel_info,other_info,setting,settings) values(?,?,?,1,?,?,?,0,'{}','{}','{}','{}')",
                (kind,"local-fixture-only",name,model,",".join(groups),"http://127.0.0.1:41327")).lastrowid
        conn.execute("update channels set channel_info=cast(channel_info as blob) where id=?", (cid,))
        for group in groups:
            conn.execute("insert or ignore into abilities (`group`,model,channel_id,enabled) values(?,?,?,1)",(group,model,cid))
    ratios = {g:1 for g in ["default","vip","cli-alt","cli-empty"]}
    options = {"GroupRatio":json.dumps(ratios),"UserUsableGroups":json.dumps({g:g for g in ratios}),
               "ModelRatio":json.dumps({model:0.01 for _,model,_ in configs}),"checkin_setting.enabled":"true","performance_setting.monitor_disk_threshold":"99"}
    conn.executemany("insert or replace into options (`key`,value) values(?,?)",options.items())
print("Local gateway fixture ready", len(configs), "upstream protocols")
