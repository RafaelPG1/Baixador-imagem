import json, re, collections
jobs=json.load(open("jobs2.json"))
def lev(a,b):
    p=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        c=[i]
        for j,y in enumerate(b,1): c.append(min(p[j]+1,c[-1]+1,p[j-1]+(x!=y)))
        p=c
    return p[-1]
norm=lambda s:re.sub(r"[\s]","",s).replace("!","！").replace("?","？").replace(",","、").replace("，","、").replace("。","")
def acc(gt,out):
    g,o=norm(gt),norm(out)
    return max(0,1-lev(g,o)/max(1,len(g)))
g=collections.defaultdict(list)
for j in jobs:
    j["acc"]=acc(j["gt"],j["res"]["text"]) if j["lang"]!="en" else acc(j["gt"].lower(),j["res"]["text"].lower())
    g[(j["lang"],j["tipo"],j["cfg"])].append(j)
print(f'{"idioma":6}{"tipo":38}{"config":14}{"n":>3}{"acc média":>10}{"≥95%":>6}{"ok":>4}{"revisar":>8}{"vazio":>6}{"ok c/ erro":>11}{"s/leitura":>10}')
for k,v in sorted(g.items()):
    n=len(v); m=sum(x["acc"] for x in v)/n
    ok=[x for x in v if x["res"]["status"]=="ok"]; rev=sum(x["res"]["status"]=="revisar" for x in v); vz=sum(x["res"]["status"]=="vazio" for x in v)
    errado=sum(x["acc"]<0.9 for x in ok); seg=sum(x["seg"] for x in v)/n
    print(f'{k[0]:6}{k[1]:38}{k[2]:14}{n:>3}{m*100:>9.0f}%{sum(x["acc"]>=0.95 for x in v):>6}{len(ok):>4}{rev:>8}{vz:>6}{errado:>11}{seg:>9.2f}s')
print()
for j in jobs:
    if j["lang"]!="en" and (j["acc"]<0.9 or j["res"]["status"]!="ok"): print(f'{j["cfg"]:13}{j["tipo"][:12]:13}acc={j["acc"]*100:3.0f}% {j["res"]["status"]:8}conf={j["res"]["confidence"]:3} gt={j["gt"]!r} lido={j["res"]["text"]!r}')
