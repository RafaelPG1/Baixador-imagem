import random, json, os
from PIL import Image, ImageDraw, ImageFont, ImageFilter
random.seed(7)
F="/usr/share/fonts/opentype/noto/NotoSansCJK-%s.ttc"
def fonte(idx, size, peso="Regular"): return ImageFont.truetype(F%peso, size, index=idx)
JA=["ありがとう、助かりました！","本当にそう思うの？","お前なんか大嫌いだ","ドキドキ","バカ！","今日はいい天気ですね","私は学校に行きます","早く逃げろ！","何を言っているんだ","大丈夫？怪我はない？","魔王を倒しに行こう","まさか、あの勇者が負けるなんて"]
KO=["안녕하세요, 오랜만이에요","정말 그렇게 생각해?","나는 너를 믿어","빨리 도망쳐!","무슨 말을 하는 거야","오늘은 날씨가 좋네요","저는 학교에 갑니다","괜찮아? 다친 곳은 없어?","마왕을 쓰러뜨리러 가자","설마 그 용사가 지다니","고마워, 덕분에 살았어","그건 비밀이야"]
EN=["I CAN'T BELIEVE YOU DID THAT!","WHAT ARE YOU TALKING ABOUT?","THANK YOU, YOU SAVED ME","RUN AWAY, NOW!","IT'S A SECRET.","LET'S GO DEFEAT THE DEMON KING"]
amostras=[]
def salvar(img, nome, **meta):
    img.save(f"img/{nome}.png"); amostras.append({"arquivo":f"img/{nome}.png",**meta})
os.makedirs("img",exist_ok=True)
def horizontal(txt, idx, size=34, peso="Regular", fundo=255, ruido=0, blur=0, linhas=1):
    f=fonte(idx,size,peso)
    partes=[txt] if linhas==1 else [txt[:len(txt)//2], txt[len(txt)//2:]]
    w=max(int(f.getlength(p)) for p in partes)+60; h=(size+14)*len(partes)+50
    im=Image.new("L",(w,h),fundo); d=ImageDraw.Draw(im)
    for i,p in enumerate(partes): d.text((30,25+i*(size+14)),p,font=f,fill=20)
    if blur: im=im.filter(ImageFilter.GaussianBlur(blur))
    if ruido:
        px=im.load()
        for _ in range(int(w*h*ruido)): px[random.randrange(w),random.randrange(h)]=random.choice((0,255))
    return im
def vertical(txt, idx, size=34, colunas=1):
    f=fonte(idx,size,"Regular"); n=len(txt); por=(n+colunas-1)//colunas
    h=por*(size+6)+60; w=colunas*(size+24)+50
    im=Image.new("L",(w,h),255); d=ImageDraw.Draw(im)
    for c in range(colunas):
        x=w-30-(c+1)*(size+24)+12                      # colunas da direita para a esquerda
        for i,ch in enumerate(txt[c*por:(c+1)*por]): d.text((x,25+i*(size+6)),ch,font=f,fill=20)
    return im
i=0
for t in JA:
    salvar(horizontal(t,0),f"ja_h_{i}",lang="ja",tipo="horizontal",gt=t); i+=1
for t in JA[:6]:
    salvar(horizontal(t,0,peso="Bold",size=30,linhas=2,fundo=235),f"ja_h2_{i}",lang="ja",tipo="duas linhas",gt=t); i+=1
for t in JA[:6]:
    salvar(horizontal(t,0,size=22,blur=1.2,ruido=0.02,fundo=200),f"ja_d_{i}",lang="ja",tipo="degradado (pequeno, borrado, ruído)",gt=t); i+=1
for t in JA[:8]:
    salvar(vertical(t,0,colunas=1 if len(t)<=9 else 2),f"ja_v_{i}",lang="ja",tipo="vertical",gt=t); i+=1
for t in KO:
    salvar(horizontal(t,1),f"ko_h_{i}",lang="ko",tipo="horizontal",gt=t); i+=1
for t in KO[:6]:
    salvar(horizontal(t,1,peso="Bold",size=30,linhas=2,fundo=235),f"ko_h2_{i}",lang="ko",tipo="duas linhas",gt=t); i+=1
for t in KO[:6]:
    salvar(horizontal(t,1,size=22,blur=1.2,ruido=0.02,fundo=200),f"ko_d_{i}",lang="ko",tipo="degradado (pequeno, borrado, ruído)",gt=t); i+=1
for t in EN:
    salvar(horizontal(t,0,peso="Bold"),f"en_h_{i}",lang="en",tipo="horizontal",gt=t); i+=1
json.dump(amostras,open("amostras.json","w"),ensure_ascii=False,indent=1); print(len(amostras))
