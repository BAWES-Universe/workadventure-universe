"""Run from the new directory after copying the fixtures directory. Assets are synthetic samples."""
import fitz,pathlib,os,subprocess,zipfile,tempfile
root=pathlib.Path.cwd()
os.chdir("fixtures")
green=(.04,.36,.31); gold=(1,.65,.19); navy=(.07,.2,.27); cream=(1,.97,.89)
pdf=fitz.open()
p=pdf.new_page(width=552,height=724)
p.draw_rect(fitz.Rect(0,0,552,724),color=cream,fill=cream)
p.draw_rect(fitz.Rect(0,0,552,230),color=green,fill=green)
def txt(x,y,s,f=24,c=navy,font="helv"):
    p.insert_text((x,y),s,fontsize=f,fontname=font,color=c)
txt(34,54,'W I L L O W    Q U A Y',21,gold,'hebo')
txt(32,140,'Winter menu',68,cream,'tibo')
txt(36,193,'By the water from 4 pm',26,cream)
for i,(title,price) in enumerate([('Cardamom tea','1.250 KD'),('Honey cake','2.000 KD'),('Rose pudding','1.750 KD'),('Orange tart','1.250 KD')]):
    y=312+i*87
    txt(36,y,title,33,green,'tibo');txt(381,y,price,24)
    p.draw_line((36,y+23),(511,y+23),width=1.5,color=gold)
txt(34,686,'28 DECEMBER   /   WINTER OPENING',17,green,'hebo')
pdf.save('Menu.pdf')
def ff(*args):
    subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','error',*args],check=True)
with tempfile.TemporaryDirectory() as directory:
    for i,(sky,sea,first,second) in enumerate([((.98,.57,.36),(.16,.38,.44),(.79,.33,.25),(.36,.20,.28)),((.41,.69,.74),(.12,.29,.36),(.3,.47,.39),(.12,.32,.32)),((.26,.2,.39),(.05,.08,.22),(.38,.24,.46),(.21,.15,.34)),((.99,.8,.6),(.15,.49,.57),(.89,.48,.27),(.72,.3,.29))]):
        doc=fitz.open();p=doc.new_page(width=800,height=480)
        def poly(points,colour):
            p.draw_polyline(points,color=colour,fill=colour,closePath=True)
        p.draw_rect(p.rect,color=sky,fill=sky)
        p.draw_circle((556-i*96,140),91,color=cream,fill=cream)
        poly([(0,258),(120,134),(312,230),(504,185),(800,260),(800,390),(0,390)],first)
        poly([(0,320),(158,289),(271,317),(432,242),(511,263),(701,172),(800,156),(800,333),(0,333)],second)
        p.draw_rect(fitz.Rect(0,332,800,480),color=sea,fill=sea)
        for step in range(4):
            x=350+step*21
            p.draw_line((x,364+step*29),(x+82-step*14,364+step*29),color=cream,width=3)
        x=162+i*95
        poly([(x,350),(x+69,350),(x+53,364),(x+14,364)],navy)
        poly([(x+40,267),(x+40,343),(x+2,343)],cream)
        poly([(x+45,287),(x+45,343),(x+69,343)],gold)
        for j in range(3):
            y=64+22*j;jx=96+64*j
            p.draw_polyline([(jx,y),(jx+19,y+11),(jx+43,y-3)],color=navy,width=3)
        p.get_pixmap().save(str(pathlib.Path(directory)/f'{i}.jpg'))
    sample=pathlib.Path(directory)
    ff('-i',str(sample/'0.jpg'),'-threads','1','Photo.jpg')
    ff('-loop','1','-i',str(sample/'1.jpg'),'-vf',"zoompan=z='min(zoom+0.002,1.18)':d=72:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=640x384:fps=18",'-t','4','-pix_fmt','yuv420p','-c:v','libx264','-threads','1','Stage.mp4')
    ff('-f','lavfi','-i','sine=frequency=400:duration=3','-i',str(sample/'2.jpg'),'-filter:a','tremolo=f=2.5:d=0.82','-map','0:a','-map','1:v','-codec:v','copy','-id3v2_version','3','-metadata:s:v','title=Cover','-metadata:s:v','comment=Cover (front)','Sample.mp3')
    with zipfile.ZipFile("Pictures.zip","w") as z:
        for i in range(4): z.write(sample/f'{i}.jpg',f'Waterfront-{i}.jpg')
