import json, subprocess, time, sys, os
from PIL import Image, ImageOps
am=json.load(open("amostras.json")); os.makedirs("tsv",exist_ok=True); os.makedirs("pre",exist_ok=True)
def prep(arq):
    im=Image.open(arq).convert("L"); esc=3 if im.height<45 else 2
    im=im.resize((im.width*esc,im.height*esc),Image.LANCZOS); im=ImageOps.autocontrast(im,cutoff=1)
    out="pre/"+os.path.basename(arq); im.save(out); return out
def cfgs(a):
    if a["lang"]=="ja" and a["tipo"]=="vertical": return [("jpn_vert psm5","jpn_vert","5"),("jpn psm5","jpn","5"),("jpn psm6","jpn","6")]
    return [({"ja":"jpn psm6","ko":"kor psm6","en":"eng psm6"}[a["lang"]],{"ja":"jpn","ko":"kor","en":"eng"}[a["lang"]],"6")]
jobs=[]
for a in am:
    p=prep(a["arquivo"])
    for nome,l,psm in cfgs(a):
        t=time.time(); out=f"tsv/{os.path.basename(a['arquivo'])}.{nome.replace(' ','_')}"
        subprocess.run(["tesseract",p,out,"-l",l,"--psm",psm,"tsv"],capture_output=True)
        jobs.append({**a,"cfg":nome,"tsv":out+".tsv","seg":round(time.time()-t,2)})
json.dump(jobs,open("jobs.json","w"),ensure_ascii=False)
print(len(jobs),"leituras")
