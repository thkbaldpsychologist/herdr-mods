// Small Python programs that run on whichever machine is looked at.
export const SCAN = String.raw`# Prints, as JSON, what this person's programs are listening on and the phones that are running.
# Of a program's environment only HC_TERMINAL_ID and HC_SESSION are looked at: who started it.
import json,os,re,subprocess,sys,time
MAC=sys.platform=="darwin"
def sh(*a,t=12):
    try: return subprocess.run(a,capture_output=True,text=True,timeout=t,errors="replace").stdout
    except Exception: return ""
ports={}
def add(pid,addr):
    host,_,port=addr.rpartition(":")
    if port.isdigit(): ports.setdefault(int(pid),set()).add((host.strip("[]") or "*",int(port)))
if MAC:
    pid=None
    for l in sh("/usr/sbin/lsof","-nP","-a","-u",str(os.getuid()),"-iTCP","-sTCP:LISTEN","-Fpn").split("\n"):
        if l[:1]=="p": pid=l[1:]
        elif l[:1]=="n" and pid: add(pid,l[1:])
else:
    for l in sh("ss","-Hltnp").split("\n"):
        f=l.split()
        for p in set(re.findall(r"pid=(\d+)",l)):
            if len(f)>3: add(p,f[3])
procs={}
for l in sh("ps","-axo" if MAC else "-eo","pid=,ppid=,uid=,rss=,pcpu=,lstart=,args=" if not MAC else "pid=,ppid=,uid=,rss=,%cpu=,lstart=,command=","-ww").split("\n"):
    m=re.match(r"\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\d{4})\s+(.*)",l)
    if m: procs[int(m[1])]={"pid":int(m[1]),"ppid":int(m[2]),"uid":int(m[3]),"rss":int(m[4]),"cpu":float(m[5]),"start":m[6],"cmd":m[7]}
def epoch(t):
    # ps writes the date in the order of the person's language.
    m=re.search(r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)",t or ""); n=re.search(r"\b(\d{1,2})\b(?!:)",re.sub(r"\S*:\S*","",t or "")); c=re.search(r"(\d+):(\d+):(\d+)",t or ""); y=re.search(r"\d{4}",t or "")
    if not (m and n and c and y): return None
    return int(time.mktime((int(y[0]),"JanFebMarAprMayJunJulAugSepOctNovDec".index(m[1])//3+1,int(n[1]),int(c[1]),int(c[2]),int(c[3]),0,0,-1)))
kids={}
for p in procs.values(): kids.setdefault(p["ppid"],[]).append(p["pid"])
# Who is connected right now, by local port: a server somebody uses is not a forgotten one.
links={}
for l in (sh("/usr/sbin/lsof","-nP","-a","-u",str(os.getuid()),"-iTCP","-sTCP:ESTABLISHED","-Fn") if MAC else sh("ss","-Htn","state","established")).split("\n"):
    a=l[1:].split("->")[0] if MAC and l[:1]=="n" else (l.split()[2] if not MAC and len(l.split())>3 else "")
    n=a.rpartition(":")[2]
    if n.isdigit(): links[int(n)]=links.get(int(n),0)+1
# Real memory on a Mac: adding up rss counts what programs share many times over.
if MAC:
    for l in sh("/usr/bin/top","-l","1","-stats","pid,mem").split("\n"):
        m=re.match(r"\s*(\d+)\*?\s+([\d.]+)([BKMG])",l)
        if m and int(m[1]) in procs: procs[int(m[1])]["rss"]=int(float(m[2])*{"B":1/1024,"K":1,"M":1024,"G":1048576}[m[3]])
def env(pid):
    if MAC: raw=sh("ps","-Eww","-o","command=","-p",str(pid)).split(" ")
    else:
        try: raw=open(f"/proc/{pid}/environ","rb").read().decode("utf8","replace").split("\0")
        except Exception: raw=[]
    out={}
    for v in raw:
        for k in ("HC_TERMINAL_ID","HC_SESSION"):
            if v.startswith(k+"="): out[k]=v[len(k)+1:][:60]
    return out
def cwd(pid):
    if not MAC:
        try: return os.readlink(f"/proc/{pid}/cwd")
        except Exception: return None
    for l in sh("/usr/sbin/lsof","-a","-d","cwd","-p",str(pid),"-Fn").split("\n"):
        if l[:1]=="n": return l[1:]
def unit(pid):
    if MAC: return None
    try: s=open(f"/proc/{pid}/cgroup").read()
    except Exception: return None
    m=[x for x in re.findall(r"/([\w@.\\-]+)\.service",s) if not x.startswith(("user@","hc-hold"))]
    return {"name":m[-1],"mine":"/user@" in s} if m else None
AGENT=re.compile(r"(^|/)(claude|codex|agy|gemini|opencode)(\s|$|\.js)|/claude/versions/|/codex/|codex-cli|\bmcp\b|-mcp\b|/ChatCut\.app/")
RUNNER=re.compile(r"^(\S*/)?(node|npm|npx|pnpm|yarn|bun|bunx|python[\d.]*|Python|uv|uvx|flutter|dart|make|ruby|turbo|next|vite|deno|poetry)(\s|$)|^npm (run|exec|start)|^next-server|^pnpm |^yarn ")
def top(pid):
    # The program that started it, as long as it is still the same kind of thing (npm -> node -> next-server).
    while True:
        up=procs.get(procs[pid]["ppid"])
        if not up or up["pid"]<=1 or up["uid"]!=os.getuid() or not RUNNER.search(up["cmd"]) or AGENT.search(up["cmd"]): return pid
        pid=up["pid"]
def tree(pid):
    out=[pid]
    for k in kids.get(pid,[]): out+=tree(k)
    return out
def repo(d):
    while d and d not in ("/",os.path.expanduser("~")):
        if os.path.exists(d+"/.git"): return d
        d=os.path.dirname(d)
def info(pid):
    p=procs[pid]; t=top(pid); e=env(pid); d=cwd(pid)
    return {"pid":pid,"top":t,"topStart":procs[t]["start"],"topCmd":procs[t]["cmd"][:600],"count":len(tree(t)),"start":p["start"],"at":epoch(p["start"]),"cmd":p["cmd"][:600],"rss":sum(procs[x]["rss"] for x in tree(t) if x in procs),"cpu":round(sum(procs[x]["cpu"] for x in tree(t) if x in procs),1),"cwd":d,"repo":repo(d),"term":e.get("HC_TERMINAL_ID"),"session":e.get("HC_SESSION"),"unit":unit(pid),"agent":bool(AGENT.search(p["cmd"]))}
out={"home":os.path.expanduser("~"),"now":sh("date","+%s").strip(),"servers":[],"phones":[]}
for pid,a in ports.items():
    if pid in procs and procs[pid]["uid"]==os.getuid(): out["servers"].append({**info(pid),"links":sum(links.get(n,0) for h,n in a),"ports":sorted([{"host":h,"port":n} for h,n in a],key=lambda x:x["port"])})
def users(word):
    # Programs that name this phone in their command (flutter run -d <id>): that tells whose it is.
    for p in procs.values():
        if word in p["cmd"] and "launchd_sim" not in p["cmd"] and "CoreSimulator" not in p["cmd"] and p["pid"]!=os.getpid() and "scan" not in p["cmd"][:40]:
            e=env(p["pid"])
            if e.get("HC_TERMINAL_ID"): return {"term":e["HC_TERMINAL_ID"],"session":e.get("HC_SESSION"),"by":p["cmd"][:160]}
    return {}
if MAC:
    try: sims=json.loads(sh("xcrun","simctl","list","devices","booted","-j") or "{}").get("devices",{})
    except Exception: sims={}
    for rt,l in sims.items():
        for s in l:
            if s.get("state")!="Booted": continue
            u=s["udid"]; apps=re.findall(r"UIKitApplication:([\w.-]+?)(?:\[|\s|$)",sh("xcrun","simctl","spawn",u,"launchctl","list"))
            boot=next((p for p in procs.values() if "launchd_sim" in p["cmd"] and u in p["cmd"]),None)
            out["phones"].append({"kind":"ios","id":u,"name":s["name"],"os":rt.split(".")[-1].replace("-"," ",1).replace("-","."),"apps":sorted({x for x in apps if not x.startswith("com.apple.")}),"at":epoch(boot and boot["start"]),"rss":sum(procs[x]["rss"] for x in tree(boot["pid"])) if boot else 0,**users(u)})
adb=next((x for x in (os.path.expanduser("~/Library/Android/sdk/platform-tools/adb"),os.path.expanduser("~/Android/Sdk/platform-tools/adb"),"/opt/homebrew/bin/adb","/usr/bin/adb") if os.path.exists(x)),None)
# Only ask adb when its server is already up: asking would start one.
if adb and any(re.search(r"\badb\b.*fork-server",p["cmd"]) for p in procs.values()):
    for l in sh(adb,"devices","-l").split("\n")[1:]:
        f=l.split()
        if len(f)<2: continue
        emu=f[0].startswith("emulator-"); q=next((procs[pid] for pid,a in ports.items() if pid in procs and "qemu-system" in procs[pid]["cmd"] and any(n==int(f[0][9:]) for h,n in a)),None) if emu else None
        top_=re.findall(r"topResumedActivity.*? ([\w.]+)/",sh(adb,"-s",f[0],"shell","dumpsys activity activities | grep -m1 topResumedActivity")) if f[1]=="device" else []
        top_=[x for x in top_ if not re.search(r"launcher|com\.android\.(systemui|settings)",x)]
        e=env(q["pid"]) if q else {}
        avd=re.search(r"-avd (\S+)",q["cmd"]) if q else None
        out["phones"].append({"kind":"android","emulator":emu,"id":f[0],"adb":adb,"name":(avd[1] if avd else (re.findall(r"model:(\S+)",l) or [f[0]])[0]).replace("_"," "),"os":"Android","state":f[1],"apps":top_,"at":epoch(q and q["start"]),"rss":q["rss"] if q else 0,"pid":q["pid"] if q else None,"window":bool(q) and "-no-window" not in q["cmd"],"mirror":next((x for x in ("/opt/homebrew/bin/scrcpy","/usr/local/bin/scrcpy") if MAC and f[1]=="device" and os.path.exists(x)),None),**({"term":e["HC_TERMINAL_ID"],"session":e.get("HC_SESSION")} if e.get("HC_TERMINAL_ID") else users(f[0]))})
print(json.dumps(out))
`;

export const STOP = String.raw`# argv: pid, its start time as the scan gave it, "term" or "kill". Ends that program and what it started, only if it is still the same one.
import json,os,re,signal,subprocess,sys,time
pid,start,how=int(sys.argv[1]),sys.argv[2],sys.argv[3]
def table():
    out={}
    for l in subprocess.run(["ps","-axo","pid=,ppid=,uid=,lstart="],capture_output=True,text=True).stdout.split("\n"):
        m=re.match(r"\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\d{4})",l)
        if m: out[int(m[1])]=(int(m[2]),int(m[3]),m[4])
    return out
t=table()
if pid not in t or pid<2: print(json.dumps({"gone":True,"already":True})); sys.exit()
if t[pid][1]!=os.getuid() or t[pid][2].split()!=start.split(): print(json.dumps({"error":"That number now belongs to another program. Nothing was stopped."})); sys.exit()
def tree(p): return [p]+[x for k,v in t.items() if v[0]==p for x in tree(k)]
mine={os.getpid(),os.getppid()}; all_=[p for p in tree(pid) if p not in mine and t[p][1]==os.getuid()]
for p in all_:
    try: os.kill(p,signal.SIGKILL if how=="kill" else signal.SIGTERM)
    except ProcessLookupError: pass
for _ in range(25):
    time.sleep(.2); n=table(); left=[p for p in all_ if p in n and n[p][2]==t[p][2]]
    if not left: break
print(json.dumps({"gone":not left,"left":len(left)}))
`;

export const WHO = String.raw`# stdin argv[1]: [{"id","at" (epoch seconds),"words":[...]}]. For each, the conversation (Claude Code or Codex) that ran
# a command naming one of the words at the moment the program started. Reads only the lines of those minutes.
import glob,json,mmap,os,re,subprocess,sys,time
from datetime import datetime,timezone
H=os.path.expanduser("~"); items=json.loads(sys.argv[1]); best={}
files=glob.glob(H+"/.claude/projects/*/*.jsonl")+glob.glob(H+"/.codex/sessions/*/*/*/*.jsonl")
first={}
def born(f,mm):
    if f not in first:
        m=re.search(rb'"timestamp":"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)',mm[:200000]); first[f]=stamp(m[1].decode()) if m else 0
    return first[f]
def stamp(s): return datetime.strptime(s[:19],"%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
def command(d):
    p=d.get("payload") or {}
    if p.get("type") in ("function_call","custom_tool_call","local_shell_call"): return json.dumps(p)
    c=(d.get("message") or {}).get("content")
    return " ".join(json.dumps(b.get("input"),ensure_ascii=False) for b in c if isinstance(b,dict) and b.get("type")=="tool_use") if isinstance(c,list) else ""
for f in files:
    try:
        st=os.stat(f); todo=[i for i in items if st.st_mtime>=i["at"]-5]
        if not todo or not st.st_size: continue
        with open(f,"rb") as h, mmap.mmap(h.fileno(),0,access=mmap.ACCESS_READ) as mm:
            b=born(f,mm)
            for i in todo:
                if b>i["at"]+5: continue
                seen=set()
                for t in range(int(i["at"]-120)//60,int(i["at"]+5)//60+1):
                    key=datetime.fromtimestamp(t*60,timezone.utc).strftime('"timestamp":"%Y-%m-%dT%H:%M').encode(); at=0
                    while True:
                        at=mm.find(key,at)
                        if at<0: break
                        a=mm.rfind(b"\n",0,at)+1; z=mm.find(b"\n",at); z=len(mm) if z<0 else z; at=z
                        if a in seen: continue
                        seen.add(a)
                        try: d=json.loads(mm[a:z])
                        except Exception: continue
                        when=stamp(d.get("timestamp") or "1970-01-01T00:00:00"); c=command(d)
                        if not i["at"]-120<=when<=i["at"]+3 or not c: continue
                        score=sum(1 for w in i["words"] if re.search(r"(?<![\w])"+re.escape(w)+r"(?![\w])",c))
                        if score and (score,when)>best.get(i["id"],((0,0),))[0]: best[i["id"]]=((score,when),f)
    except OSError: continue
def title(f):
    if "/.codex/" in f:
        sid=re.search(r"([0-9a-f-]{36})\.jsonl",f); out=None
        try:
            for l in open(H+"/.codex/session_index.jsonl",errors="replace"):
                d=json.loads(l)
                if sid and d.get("id")==sid[1]: out=d.get("thread_name")
        except Exception: pass
        return sid and sid[1],out
    out=None
    for l in open(f,errors="replace"):
        if '"ai-title"' in l[:60] or '"custom-title"' in l[:60]:
            try: d=json.loads(l); out=d.get("customTitle") or d.get("aiTitle") or out
            except Exception: pass
    return os.path.basename(f)[:-6],out
open_={}
for s in glob.glob(H+"/.claude/sessions/*.json"):
    try: d=json.load(open(s)); os.kill(int(d["pid"]),0); open_[d["sessionId"]]=int(d["pid"])
    except Exception: pass
def term(pid):
    if sys.platform=="darwin": raw=subprocess.run(["ps","-Eww","-o","command=","-p",str(pid)],capture_output=True,text=True).stdout.split(" ")
    else:
        try: raw=open(f"/proc/{pid}/environ").read().split("\0")
        except Exception: raw=[]
    return next((v[15:] for v in raw if v.startswith("HC_TERMINAL_ID=")),None)
out={}
for k,(score,f) in best.items():
    sid,name=title(f); out[k]={"title":name,"agent":"codex" if "/.codex/" in f else "claude","term":term(open_[sid]) if sid in open_ else None}
print(json.dumps(out))
`;

export const TRACK = String.raw`# argv[1]: [{"id","kind":"claude"|"codex"|"agy","pid","cwd","title","seen":{"file","size","prs"}}]. Prints, for each, the pull
# requests it made or worked on ("owner/repo#12"), what it pushed straight to the main branch ("owner/repo@sha"), and the state of the folder it is in. Reads only what was added since "seen".
import glob,json,mmap,os,re,subprocess,sys
H=os.path.expanduser("~"); URL=re.compile(rb"github\.com/([\w.-]+)/([\w.-]+)/pull/(\d+)"); LINK=re.compile(rb'"prUrl":"https://github\.com/([\w.-]+)/([\w.-]+)/pull/(\d+)"[^\n]*?"timestamp":"([^"]+)"')
PUSH=re.compile(rb"github\.com[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?(?:\\+[rn])+\s+[0-9a-f]{7,40}\.\.([0-9a-f]{7,40})\s+\S+ -> (?:master|main)\b")
WHEN=re.compile(rb'"(?:timestamp|created_at)":"([^"]+)"')
def opened(pid):
    if os.path.isdir(f"/proc/{pid}/fd"):
        out=[]
        for n in os.listdir(f"/proc/{pid}/fd"):
            try: out.append(os.readlink(f"/proc/{pid}/fd/{n}"))
            except OSError: pass
        return out
    r=subprocess.run(["/usr/sbin/lsof","-p",str(pid),"-Fn"],capture_output=True,text=True,errors="replace")
    return [l[1:] for l in r.stdout.split("\n") if l[:1]=="n"]
def session(kind,pid,title,cwd):
    if kind=="claude":
        sid=json.load(open(f"{H}/.claude/sessions/{pid}.json"))["sessionId"]
        return next(iter(glob.glob(f"{H}/.claude/projects/*/{sid}.jsonl")),None)
    if kind=="codex":
        mine=[]
        for f in {f for f in opened(pid) if re.search(r"/\.codex/sessions/.*/rollout-[^/]*\.jsonl$",f)}:
            with open(f,"rb") as h:
                if b'"source":{"subagent"' not in h.readline(20000): mine.append(f)
        if mine: return max(mine,key=os.path.getmtime)
        # A Codex that runs through its daemon holds no file: its tab has the chat's title.
        named=set()
        try:
            for l in open(H+"/.codex/session_index.jsonl",errors="replace"):
                d=json.loads(l)
                if title and d.get("thread_name")==title: named.add(d["id"])
        except Exception: pass
        for f in sorted(glob.glob(H+"/.codex/sessions/*/*/*/rollout-*.jsonl"),key=os.path.getmtime,reverse=True)[:60]:
            if f[-42:-6] in named: return f
            with open(f,"rb") as h: first=h.readline(20000)
            if not named and cwd and b'"source":{"subagent"' not in first and ('"cwd":"%s"'%cwd).encode() in first: return f
        return None
    for f in opened(pid):
        m=re.search(r"/antigravity-cli/presence/([^/]*)\.lock$",f)
        if m:
            p=f"{H}/.gemini/antigravity-cli/brain/{m[1]}/.system_generated/logs/transcript_full.jsonl"
            return p if os.path.exists(p) else None
def prs(kind,f,start):
    out={}
    with open(f,"rb") as h, mmap.mmap(h.fileno(),0,access=mmap.ACCESS_READ) as mm:
        if kind=="claude":
            at=start
            while True:
                at=mm.find(b'"type":"pr-link"',at)
                if at<0: break
                end=mm.find(b"\n",at); end=len(mm) if end<0 else end
                m=LINK.search(mm[at:end])
                if m: out[f"{m[1].decode()}/{m[2].decode()}#{int(m[3])}"]=m[4].decode()
                at=end
        else:
            # The address GitHub answered with, right after a command that made, merged or pushed one.
            at=max(0,start-40000)
            while True:
                at=mm.find(b"gh pr ",at)
                if at<0: break
                verb=mm[at+6:at+12]
                if verb.startswith((b"create",b"merge")):
                    m=URL.search(mm[at:at+40000])
                    if m: out[f"{m[1].decode()}/{m[2].decode()}#{int(m[3])}"]=None
                at+=6
        for m in PUSH.finditer(mm,max(0,start-2000)):
            a=mm.rfind(b"\n",0,m.start())+1; t=WHEN.search(mm[a:a+600]) or WHEN.search(mm[max(a,m.start()-600):m.start()])
            out[f"{m[1].decode()}/{m[2].decode()}@{m[3].decode()[:10]}"]=t and t[1].decode()
    return out
def git(d,*a):
    r=subprocess.run(["git","-C",d,*a],capture_output=True,text=True,errors="replace",timeout=10)
    return r.stdout.strip() if r.returncode==0 else None
def folder(d):
    if not d or d==H or not os.path.isdir(d): return None
    top=git(d,"rev-parse","--show-toplevel")
    if not top or top==H: return None
    url=git(top,"remote","get-url","origin") or ""; m=re.search(r"github\.com[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?$",url)
    return {"top":top,"repo":m and f"{m[1]}/{m[2]}","branch":git(top,"rev-parse","--abbrev-ref","HEAD"),"unpushed":int(git(top,"rev-list","--count","HEAD","--not","--remotes") or 0)}
out={}
for a in json.loads(sys.argv[1]):
    o=out[a["id"]]={"file":None,"size":0,"prs":{},"folder":None}
    try: o["folder"]=folder(a.get("cwd"))
    except Exception: pass
    try:
        f=session(a["kind"],int(a["pid"]),a.get("title"),a.get("cwd")); seen=a.get("seen") or {}
        if not f: continue
        size=os.path.getsize(f); same=seen.get("file")==f and size>=seen.get("size",0)
        o["prs"]=dict(seen.get("prs") or {}) if same else {}
        if size and not (same and size==seen.get("size")): o["prs"].update(prs(a["kind"],f,seen["size"] if same else 0))
        o["file"],o["size"]=f,size
    except Exception as e: o["error"]=type(e).__name__
print(json.dumps(out))
`;

export const REPOS = String.raw`# argv: "look" [fetch]          every git repository under ~/dev and its worktrees, as JSON
#       "size" <folder>...       how big those folders are, in KB
#       "remove" <repo> <folder> takes away one worktree; git refuses when it holds anything uncommitted
#       "update" <folder>        brings a checkout to its branch on GitHub, only when that needs no merge
import glob,json,os,re,subprocess,sys,time
from concurrent.futures import ThreadPoolExecutor
H=os.path.expanduser("~"); E={**os.environ,"GIT_TERMINAL_PROMPT":"0","GIT_OPTIONAL_LOCKS":"0","GIT_SSH_COMMAND":"ssh -oBatchMode=yes","LC_ALL":"C","PATH":os.environ.get("PATH","")+":/opt/homebrew/bin:/usr/local/bin"}
def git(d,*a,t=25):
    try: return subprocess.run(["git","-C",d,*a],capture_output=True,text=True,errors="replace",timeout=t,env=E)
    except Exception as e: return subprocess.CompletedProcess(a,99,"",str(e))
def ask(d,*a,**k):
    r=git(d,*a,**k); return r.stdout.strip() if r.returncode==0 else None
def num(x): return int(x) if x and x.isdigit() else 0
mode=sys.argv[1]
if mode=="size":
    def du(p):
        r=subprocess.run(["du","-sk",p],capture_output=True,text=True); return p,num((r.stdout.split() or [""])[0])
    with ThreadPoolExecutor(3) as x: print(json.dumps(dict(x.map(du,sys.argv[2:])))); sys.exit()
if mode=="remove":
    r=git(sys.argv[2],"worktree","remove",sys.argv[3],t=180); print(json.dumps({"ok":r.returncode==0,"why":(r.stderr.strip().split("\n") or [""])[-1][:300]})); sys.exit()
if mode=="update":
    d=sys.argv[2]; r=git(d,"fetch","--quiet",t=90)
    if r.returncode==0: r=git(d,"merge","--ff-only","@{u}",t=90)
    why=[l for l in (r.stderr+r.stdout).strip().split("\n") if l.strip()]
    print(json.dumps({"ok":r.returncode==0,"why":" ".join(why[:3])[:400]})); sys.exit()
repos={}; loose=[]
for d in sorted(glob.glob(H+"/dev/*/")):
    d=d.rstrip("/")
    if os.path.islink(d): continue
    if not os.path.exists(d+"/.git"):
        kids=[k for k in os.listdir(d) if not k.startswith(".")]
        if kids and not glob.glob(d+"/*/.git"): loose.append({"path":d,"files":len(kids),"at":os.path.getmtime(d)})
        for k in glob.glob(d+"/*/.git"):
            c=ask(os.path.dirname(k),"rev-parse","--path-format=absolute","--git-common-dir")
            if c: repos.setdefault(c,None)
        continue
    c=ask(d,"rev-parse","--path-format=absolute","--git-common-dir")
    if c: repos.setdefault(c,None)
def merged(slug):
    # Squashed pull requests leave no trace in git: a branch whose last commit was a merged one's is in.
    if not slug: return set()
    try:
        r=subprocess.run(["gh","pr","list","-R",slug,"--state","merged","--limit","400","--json","headRefOid","-q",".[].headRefOid"],capture_output=True,text=True,timeout=30,env=E)
        return set(r.stdout.split())
    except Exception: return set()
def cwds():
    # Folders some program is working in right now.
    if sys.platform=="darwin":
        r=subprocess.run(["/usr/sbin/lsof","-a","-u",str(os.getuid()),"-d","cwd","-Fn"],capture_output=True,text=True,errors="replace")
        return {l[1:] for l in r.stdout.split("\n") if l[:1]=="n"}
    out=set()
    for p in glob.glob("/proc/[0-9]*/cwd"):
        try: out.add(os.readlink(p))
        except OSError: pass
    return out
USED=cwds()
def touched(p):
    # A copy somebody made or used in the last day isn't finished, even if it holds nothing yet.
    g=ask(p,"rev-parse","--path-format=absolute","--git-dir") or p; new=0
    for f in (p+"/.git",g+"/index",g+"/HEAD",g+"/logs/HEAD"):
        try: new=max(new,os.path.getmtime(f))
        except OSError: pass
    return time.time()-new<86400
def repo(c):
    main=os.path.dirname(c) if c.endswith("/.git") else c
    url=ask(main,"remote","get-url","origin"); m=re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?$",url or "")
    if url and "fetch" in sys.argv[2:]:
        f=c+"/FETCH_HEAD"
        if not os.path.exists(f) or time.time()-os.path.getmtime(f)>1800: git(main,"fetch","--quiet","--no-tags","origin",t=45)
    trunk=(ask(main,"symbolic-ref","--short","refs/remotes/origin/HEAD") or next((b for b in ("origin/main","origin/master") if ask(main,"rev-parse","--verify","-q",b)),None))
    heads=merged(m and m[1]); trees=[]; cur={}
    for l in (ask(main,"worktree","list","--porcelain") or "").split("\n")+[""]:
        k,_,v=l.partition(" ")
        if not l:
            if cur.get("worktree") and "bare" not in cur: trees.append(cur)
            cur={}
        else: cur[k]=v or True
    out=[]
    for i,t in enumerate(trees):
        p=t["worktree"]
        if not os.path.isdir(p): continue
        st=(ask(p,"status","--porcelain",t=60) or "").splitlines(); head=t.get("HEAD")
        alone=num(ask(p,"rev-list","--count","HEAD","--not","--remotes"))
        in_=bool(trunk and (git(p,"merge-base","--is-ancestor","HEAD",trunk).returncode==0 or head in heads))
        if not in_ and alone and trunk:
            # Every change is already in the main branch under another commit (cherry-picked, rebased).
            ch=ask(p,"cherry",trunk,"HEAD"); in_=ch is not None and ch!="" and not any(x.startswith("+") for x in ch.split("\n"))
        out.append({"path":p,"main":i==0,"branch":(t.get("branch") or "").replace("refs/heads/","") or None,"dirty":sum(1 for x in st if not x.startswith("??")),"new":sum(1 for x in st if x.startswith("??")),"alone":0 if in_ else alone,"merged":in_,"locked":"locked" in t,"fresh":i>0 and touched(p),"busy":any(u==p or u.startswith(p+"/") for u in USED),"at":num(ask(p,"log","-1","--format=%ct")),"behind":num(ask(p,"rev-list","--count","HEAD..@{u}")) if i==0 else 0,"late":num(ask(p,"rev-list","--count","HEAD.."+trunk)) if i==0 and trunk else 0})
    return {"path":main,"name":os.path.basename(main),"slug":m and m[1],"remote":bool(url),"trunk":trunk,"stashes":len((ask(main,"stash","list") or "").splitlines()),"trees":out}
with ThreadPoolExecutor(8) as x: got=list(x.map(repo,repos))
s=os.statvfs(H)
print(json.dumps({"home":H,"repos":[g for g in got if g["trees"]],"loose":loose,"disk":round(100-100*s.f_bavail/s.f_blocks),"free":s.f_bavail*s.f_frsize//1024}))
`;

export const CHECKS = String.raw`# Prints, as JSON, the checks agents scheduled for themselves in chats used in the last 14 days, that nobody cancelled:
# Claude Code's CronCreate and ScheduleWakeup, Antigravity's schedule tool, and the Codex app's automations ("app" says which).
# "pid" = the chat is open now; a closed chat runs nothing.
import glob,json,mmap,os,re,sqlite3,subprocess,sys,time,urllib.parse
from datetime import datetime,timezone
H=os.path.expanduser("~"); now=time.time(); out=[]
def stamp(s):
    try: return datetime.strptime(s[:19],"%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
    except Exception: return 0
def term(pid):
    if sys.platform=="darwin": raw=subprocess.run(["ps","-Eww","-o","command=","-p",str(pid)],capture_output=True,text=True).stdout.split(" ")
    else:
        try: raw=open(f"/proc/{pid}/environ").read().split("\0")
        except Exception: raw=[]
    return next((v[15:] for v in raw if v.startswith("HC_TERMINAL_ID=")),None)
def text(c):
    return c if isinstance(c,str) else " ".join(str(b.get("text","")) for b in c if isinstance(b,dict)) if isinstance(c,list) else ""
live={}
for s in glob.glob(H+"/.claude/sessions/*.json"):
    try: d=json.load(open(s)); os.kill(int(d["pid"]),0); live[d["sessionId"]]=(int(d["pid"]),(d.get("startedAt") or 0)/1000,d.get("status"))
    except Exception: pass
KEYS=(b'"CronCreate"',b'"CronDelete"',b'"ScheduleWakeup"',b'session_cron_carry',b'Scheduled ',b'Cancelled job',b'Next wakeup scheduled',b'"promptSource":"system"',b'"ai-title"',b'"custom-title"')
def lines(mm):
    at=set()
    for k in KEYS:
        i=mm.find(k)
        while i>=0:
            z=mm.find(b"\n",i); z=len(mm) if z<0 else z
            at.add((mm.rfind(b"\n",0,i)+1,z)); i=mm.find(k,z)
    for a,z in sorted(at): yield mm[a:z]
# cron fields: minute hour day month weekday, in this machine's own time
def field(t,lo,hi):
    r=set()
    for p in t.split(","):
        p,_,n=p.partition("/"); n=int(n or 1)
        a,b=(lo,hi) if p=="*" else (int(p.split("-")[0]),int(p.split("-")[-1]) if "-" in p else (hi if _ else int(p)))
        r|=set(range(a,b+1,n))
    return r
def times(cron):
    m,h,dom,mon,dow=cron.split(); M,Ho,D,Mo=field(m,0,59),field(h,0,23),field(dom,1,31),field(mon,1,12); W={x%7 for x in field(dow,0,7)}
    def ok(t):
        x=time.localtime(t); d,w=x.tm_mday in D,(x.tm_wday+1)%7 in W
        return x.tm_min in M and x.tm_hour in Ho and x.tm_mon in Mo and ((d or w) if dom!="*" and dow!="*" else d and w)
    def look(t,step):
        t=int(t//60*60)
        for _ in range(60*24*32):
            t+=60*step
            if ok(t): return t
    return look
def words(cron,once,nxt):
    m,h,dom,mon,dow=cron.split()
    if once: return "once"+(time.strftime(", %d %b %H:%M",time.localtime(nxt)) if nxt else "")
    if h=="*" and dom==mon==dow=="*":
        if m.startswith("*/"): return f"every {m[2:]} minutes"
        if m=="*": return "every minute"
        if m.isdigit(): return "every hour"
        return f"{len(field(m,0,59))} times an hour"
    if m.isdigit() and dom==mon=="*":
        if h.startswith("*/"): return f"every {h[2:]} hours"
        at=", ".join(f"{x:02d}:{int(m):02d}" for x in sorted(field(h,0,23))) if h!="*" else ""
        day="every day" if dow=="*" else "Mon to Fri" if dow=="1-5" else "on "+", ".join(["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][x] for x in sorted({y%7 for y in field(dow,0,7)}))
        if at and at.count(",")<4: return f"{day} at {at}"
    return f"cron {cron}"
def timing(j,pid,since):
    look=times(j["cron"]); due=look(now-1860,-1); nxt=look(now,1); once=not j["recurring"]
    if not nxt or once and look(j["made"],1)<now-1860: return None,False,""
    # It waits while its chat works, and may start up to half an hour late.
    return nxt,bool(pid and due and due>max(j["made"],j["last"] or 0,since)+60),words(j["cron"],once,nxt)
for f in glob.glob(H+"/.claude/projects/*/*.jsonl"):
    try:
        if now-os.path.getmtime(f)>14*86400 or not os.path.getsize(f): continue
        with open(f,"rb") as h: raw=mmap.mmap(h.fileno(),0,access=mmap.ACCESS_READ)
    except OSError: continue
    if raw.find(b'"CronCreate"')<0 and raw.find(b'"ScheduleWakeup"')<0 and raw.find(b'session_cron_carry')<0: continue
    sid=os.path.basename(f)[:-6]; jobs={}; calls={}; title=cwd=None; wake=None; ran={}   # ran: the same task under an older id
    for l in lines(raw):
        try: d=json.loads(l)
        except Exception: continue
        title=d.get("customTitle") or d.get("aiTitle") or title
        at=stamp(d.get("timestamp") or "")
        if not at: continue
        cwd=d.get("cwd") or cwd
        a=d.get("attachment")
        if isinstance(a,dict) and a.get("type")=="session_cron_carry":
            for t in a.get("tasks") or []: jobs.setdefault(t["id"],{"cron":t["cron"],"prompt":t.get("prompt",""),"recurring":t.get("recurring",True),"made":(t.get("createdAt") or 0)/1000 or at,"last":None})
            continue
        c=(d.get("message") or {}).get("content")
        if d.get("isMeta") and d.get("promptSource")=="system":
            p=text(c)
            for k,j in list(jobs.items()):
                if j["prompt"] and p.startswith(j["prompt"][:200]):
                    j["last"]=ran[j["prompt"][:24]]=at
                    if not j["recurring"]: del jobs[k]
            if wake and wake["at"]<=at+90: wake=None
            continue
        for b in c if isinstance(c,list) else []:
            if not isinstance(b,dict): continue
            if b.get("type")=="tool_use" and b.get("name") in("CronCreate","CronDelete","ScheduleWakeup"):
                calls[b.get("id")]=(b["name"],b.get("input") or {})
                if b["name"]=="ScheduleWakeup" and (b.get("input") or {}).get("stop"): wake=None
            elif b.get("type")=="tool_result" and b.get("tool_use_id") in calls and not b.get("is_error"):
                name,i=calls[b["tool_use_id"]]; r=text(b.get("content"))
                m=re.search(r"(?:Scheduled|Cancelled)[^.]*? job ([0-9a-f]{6,})",r) or re.search(r"Scheduled [^.]*?\b([0-9a-f]{8})\b",r)
                if name=="CronCreate" and m: jobs[m[1]]={"cron":i.get("cron",""),"prompt":i.get("prompt",""),"recurring":i.get("recurring",True) is not False,"made":at,"last":ran.get(i.get("prompt","")[:24])}
                elif name=="CronDelete": jobs.pop(str(i.get("id")),None)
                elif name=="ScheduleWakeup":
                    s=re.search(r"\(in (\d+)s\)",r)
                    if s: wake={"at":at+int(s[1]),"prompt":i.get("prompt",""),"reason":i.get("reason",""),"made":at}
    pid,since,status=live.get(sid,(None,0,None))
    if wake and not pid and now-wake["at"]>14*86400: wake=None
    if not jobs and not wake: continue
    who={"app":"claude","session":sid,"title":title,"cwd":cwd,"pid":pid,"since":since,"busy":status=="busy","term":term(pid) if pid else None,"seen":os.path.getmtime(f)}
    for k,j in jobs.items():
        if j["recurring"] and now-j["made"]>30*86400: continue   # these end by themselves
        try:
            nxt,late,say=timing(j,pid,since)
            if not nxt: continue   # its time has passed
        except Exception: nxt,late,say=None,False,"cron "+j["cron"]
        out.append({"id":k,"what":" ".join(j["prompt"].split())[:400],"when":say,"next":nxt,"late":late,"recurring":bool(j["recurring"]),"made":j["made"],"last":j["last"],**who})
    if wake: out.append({"id":"wake","what":" ".join(wake["prompt"].split())[:400],"when":"once","next":wake["at"],"late":bool(pid and now>wake["at"]+1860),"reason":wake["reason"][:200],"ask":wake["prompt"][:20000],"recurring":False,"made":wake["made"],"last":None,**who})

# Opens a chat's database without leaving files beside it: only one that is being written to has a filled -wal.
def db(f,busy=False):
    wal=f+"-wal"; quiet=not busy and not (os.path.exists(wal) and os.path.getsize(wal))
    c=sqlite3.connect("file:"+f.replace("?","%3f").replace("#","%23")+("?immutable=1" if quiet else "?mode=ro"),uri=True,timeout=3); c.text_factory=lambda b:b.decode(errors="replace")
    return c
def ps():
    for l in subprocess.run(["ps","-axo","pid=,etime=,command="],capture_output=True,text=True,errors="replace").stdout.splitlines():
        p=l.split(None,2)
        if len(p)<3: continue
        d,_,t=p[1].rpartition("-"); n=0
        for x in t.split(":"): n=n*60+int(x)
        yield int(p[0]),now-n-int(d or 0)*86400,p[2]

# Antigravity: a step of the conversation's database per schedule; status 2 = on. The chat is open where a process holds its presence lock.
# Closing the chat cancels its schedules for good, and opening it again doesn't bring them back ("dead"): they end as 3, "Cancelled after
# n iterations", without the agent's own "kill" step; after a crash they stay 2, and turn 6 when the chat opens again.
def antigravity():
    B=H+"/.gemini/antigravity-cli"; started={p:t for p,t,c in ps() if re.search(r"(^|[/\s])agy(\s|$)",c)}; held={}
    def note(p,path):
        m=re.search(r"/antigravity-cli/presence/([0-9a-f-]{36})\.lock",path)
        if m: held[m[1]]=p
    if os.path.isdir("/proc/self/fd"):
        for p in started:
            try:
                for d in os.listdir(f"/proc/{p}/fd"):
                    try: note(p,os.readlink(f"/proc/{p}/fd/{d}"))
                    except OSError: pass
            except OSError: pass
    elif started:
        p=None
        for l in subprocess.run(["/usr/sbin/lsof","-nP","-p",",".join(map(str,started)),"-Fpn"],capture_output=True,text=True,errors="replace").stdout.splitlines():
            if l[:1]=="p": p=int(l[1:])
            elif l[:1]=="n" and p: note(p,l[1:])
    def varint(b,i):
        n=k=0
        while True:
            n|=(b[i]&127)<<k; k+=7; i+=1
            if not b[i-1]&128: return n,i
    key=lambda p:" ".join(str(p or "").split())[:40]   # the same check, set up another time
    found={}
    for f in glob.glob(B+"/conversations/*.db"):
        cid=os.path.basename(f)[:-3]
        try:
            wal=f+"-wal"; seen=max(os.path.getmtime(f),os.path.getmtime(wal) if os.path.exists(wal) and os.path.getsize(wal) else 0)
            if cid not in held and now-seen>14*86400: continue
            c=db(f,cid in held); rows={}
            for idx,status,meta,about,said in c.execute("select idx,status,metadata,task_details,step_payload from steps where step_type=132 and status in(2,3,6) and instr(metadata,?) order by idx",(b"\x12\x08schedule\x1a",)).fetchall():
                own=re.search(rb"([0-9a-f-]{36})/task-\d+",about or b"")
                if own and own[1].decode()!=cid: continue   # copied here from another conversation, where it runs
                n,i=varint(meta,meta.find(b"\x12\x08schedule\x1a")+11); a=json.loads(meta[i:i+n]); on=status==2 and cid in held; same=key(a.get("Prompt"))
                for k in [k for k,x in rows.items() if x["dead"] and x["same"]==same]: del rows[k]   # set up again since
                if not on:
                    if not a.get("CronExpression") or status==3 and b"Cancelled after" not in said[-900:]: continue
                    end=re.search(rb"\x42[\x08-\x0c]\x08(.{4,6}?)(?:\x10|\x58)",meta[i+n:],re.S); end=varint(end[1]+b"\0",0)[0] if end else seen
                    if now-end>14*86400 or cid in held and status==3 and end>started[held[cid]]: continue   # taken off by hand
                    if any(re.search(rb'"Action":\s*"kill"[^}]*/task-%d"'%idx,q) for q, in c.execute("select step_payload from steps where idx>? and step_type=132 and instr(step_payload,?)",(idx,f"{cid}/task-{idx}".encode()))): continue
                rows[idx]={"made":varint(meta,3)[0] if meta[:1]==b"\x0a" and meta[2:3]==b"\x08" else seen,"args":a,"dead":not on,"same":same}
            if not rows: continue
            # What it said when it ran: "[Message] timestamp=… sender=<conversation>/task-<step> … content=<its prompt>"
            runs={}; before={}
            for b, in c.execute("select step_payload from steps where step_type=101 and instr(step_payload,?)",(f"sender={cid}/task-".encode(),)):
                m=re.search(rb"timestamp=(\S{19})\S* sender=[0-9a-f-]{36}/task-(\d+)[^=]*=\S+ content=(.{0,200})",b,re.S)
                if m: at=stamp(m[1].decode()); runs.setdefault(int(m[2]),[]).append(at); k=key(m[3].decode(errors="ignore")); before[k]=max(at,before.get(k,0))
            found[cid]=(rows,runs,before,seen)
        except Exception as e: print(f"antigravity {cid[:8]}: {e}",file=sys.stderr)
    if not found: return
    live={x["same"] for rows,*_ in found.values() for x in rows.values() if not x["dead"]}
    for cid,(rows,*_) in sorted(found.items(),key=lambda x:-x[1][3]):   # a dead one that goes on in another chat, or is there twice
        for k,x in list(rows.items()):
            if x["dead"] and x["same"] in live: del rows[k]
        live|={x["same"] for x in rows.values()}
    names={}; cwds={}; above={}
    try:
        for i,t,w,up in db(B+"/conversation_summaries.db",True).execute("select conversation_id,title,workspace_uris,parent_conversation_id from conversation_summaries"):
            names[i]=t; above[i]=up
            if i in found: m=re.search(r"file://(/[^\"\s,\]]*)",w or ""); cwds[i]=m and urllib.parse.unquote(m[1])
    except Exception: pass
    try:
        for l in open(B+"/history.jsonl",errors="replace"):
            if any(i in l for i in found): d=json.loads(l); cwds[d.get("conversationId")]=d.get("workspace") or cwds.get(d.get("conversationId"))
    except Exception: pass
    for step,(rows,runs,before,seen) in found.items():
        cid=step
        for _ in range(5):   # a subagent's runs in the chat that started it
            if cid in held or not above.get(cid): break
            cid=above[cid]
        try: own=re.search(r'title:\s*"((?:[^"\\]|\\.)*)"',open(f"{B}/annotations/{cid}.pbtxt",errors="replace").read())
        except OSError: own=None
        pid=held.get(cid); cwd=cwds.get(cid) or cwds.get(step)
        who={"app":"antigravity","session":cid,"title":(own and own[1]) or names.get(cid) or None,"cwd":cwd if cwd and os.path.isdir(cwd) else None,"pid":pid,"since":started.get(pid),"busy":None,"term":term(pid) if pid else None,"seen":seen}
        for idx,x in rows.items():
            a=x["args"]; made=x["made"]; dead=x["dead"]; p=str(a.get("Prompt") or ""); ran=runs.get(idx,[]); last=max(ran) if ran else before.get(x["same"]); most=int(a.get("MaxIterations") or 0) or None
            if a.get("CronExpression"):
                z=re.match(r"(?:CRON_)?TZ=(\S+)\s+(.*)",a["CronExpression"]); j={"cron":z[2] if z else a["CronExpression"],"prompt":p,"recurring":most!=1,"made":made,"last":last}; own_zone=os.environ.get("TZ")
                try:
                    if z: os.environ["TZ"]=z[1]; time.tzset()
                    nxt,late,say=timing(j,None if dead else pid,started.get(pid) or 0)
                    if not nxt: continue
                    if z: say+=f" ({z[1]} time)"
                except Exception: nxt,late,say=None,False,"cron "+j["cron"]
                finally:
                    if z: os.environ.pop("TZ"); own_zone and os.environ.update(TZ=own_zone); time.tzset()
            elif a.get("DurationSeconds"):
                nxt=made+int(a["DurationSeconds"]); late=now>nxt+1860; say="once"; most=None
            else: continue
            out.append({"id":f"task-{idx}" if cid==step else f"{step[:8]}/task-{idx}","what":" ".join(p.split())[:400],"when":say,"next":nxt,"late":late,"recurring":bool(a.get("CronExpression")),"made":made,"last":last,"runs":len(ran),"most":most,"dead":dead,"ask":"This chat was closed, and that stopped a check it had scheduled. Set it up again with the schedule tool, exactly as below, and don't run it now:\n"+json.dumps({**a,**({"MaxIterations":max(1,most-len(ran))} if most else {})},ensure_ascii=False) if dead else None,**who})

# Codex: only its desktop app has schedules ("automations"); they run while the app is open.
def codex():
    f=H+"/.codex/sqlite/codex.db"
    if not os.path.exists(f): return
    pid,since=next(((p,t) for p,t,c in ps() if re.search(r"/(ChatGPT|Codex)\.app/Contents/MacOS/(ChatGPT|Codex)(\s|$)",c)),(None,None))
    def rule(r):
        d=dict(x.split("=",1) for x in re.sub(r"^RRULE:","",r.split("\n")[-1]).split(";") if "=" in x); n=int(d.get("INTERVAL",1)); kind=d.get("FREQ"); m=int(d.get("BYMINUTE","0").split(",")[0])
        if kind=="MINUTELY": return f"every {n} minutes" if n>1 else "every minute"
        if kind=="HOURLY": return "every day" if n==24 else f"every {n} hours" if n>1 else "every hour"
        at=" at "+", ".join(f"{int(h):02d}:{m:02d}" for h in d["BYHOUR"].split(",")) if d.get("BYHOUR") else ""
        days=(d.get("BYDAY") or "").split(",") if d.get("BYDAY") else []
        day="every day" if kind=="DAILY" and n==1 or len(days)==7 else "Mon to Fri" if set(days)=={"MO","TU","WE","TH","FR"} else "on "+", ".join({"MO":"Mon","TU":"Tue","WE":"Wed","TH":"Thu","FR":"Fri","SA":"Sat","SU":"Sun"}.get(x[-2:],x) for x in days) if days else {"DAILY":f"every {n} days","WEEKLY":"every week","MONTHLY":"every month"}.get(kind,"on a schedule")
        return day+at
    for i,name,prompt,nxt,last,cwds,rr,made,thread in db(f,bool(pid)).execute("select id,name,prompt,next_run_at,last_run_at,cwds,rrule,created_at,target_thread_id from automations where status='ACTIVE'"):
        sec=lambda t:t and (t/1000 if t>1e11 else t)
        try: say=rule(rr)
        except Exception: say="on a schedule"
        try: cwd=(json.loads(cwds) or [None])[0]
        except Exception: cwd=None
        nxt=sec(nxt); out.append({"app":"codex","id":i,"name":name,"what":" ".join(prompt.split())[:400],"when":say,"next":nxt,"late":bool(pid and nxt and now>max(nxt,since)+1860),"recurring":True,"made":sec(made),"last":sec(last),"session":thread or i,"title":None,"cwd":cwd,"pid":pid,"since":since,"busy":None,"term":None,"seen":sec(last) or sec(made)})
for part in (antigravity,codex):
    try: part()
    except Exception as e: print(f"{part.__name__}: {e}",file=sys.stderr)
print(json.dumps({"now":now,"checks":out}))
`;
