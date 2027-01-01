import collections.abc
import docx,pptx,openpyxl,openpyxl.styles,fitz,zipfile,pathlib,shutil,os,json,struct
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
pathlib.Path("fixtures").mkdir(exist_ok=True)
os.chdir('fixtures')
def write(name,text):pathlib.Path(name).write_text(text)
doc=docx.Document()
doc.add_heading('Catering agreement',level=1)
doc.add_paragraph('Willow Cafe • 28 December\nاتفاقية خدمات الضيافة')
doc.add_paragraph('1. The event\nA winter picnic for 60 guests. Warm drinks, dates and cakes will be served in the garden.\n\n2. Arrival\nPlease meet us outside the main hall after 4 pm.')
doc.save('Catering agreement.docx')
deck=pptx.Presentation()
slide=deck.slides.add_slide(deck.slide_layouts[6])
bg=slide.background.fill;bg.solid();bg.fore_color.rgb=RGBColor(22,53,48)
for n,c in enumerate([(255,181,47),(252,106,69),(81,162,147)]):
 shape=slide.shapes.add_shape(pptx.enum.shapes.MSO_AUTO_SHAPE_TYPE.OVAL, Inches(6+n*.8),Inches(.6+n*.87),Inches(3.45),Inches(3.45));shape.fill.solid();shape.fill.fore_color.rgb=RGBColor(*c);shape.line.fill.background()
shape=slide.shapes.add_textbox(Inches(.4),Inches(2.6),Inches(6),Inches(3))
for i,txt in enumerate(['Winter opening','بداية الشتاء']):
 p=shape.text_frame.add_paragraph();p.text=txt;p.font.size=Pt([37,26][i]);p.font.bold=True;p.font.color.rgb=RGBColor(250,240,230)
deck.save('Winter opening.pptx')
w=openpyxl.Workbook();sh=w.active;sh.append(['Item','Supplier','Cost KD'])
for i in range(6):sh.append([['Flour','Butter','Dates','Tea','Mint','Cocoa'][i],'Garden',10+i*3])
for cell in sh[1]: cell.fill=openpyxl.styles.PatternFill('solid',fgColor='20865B');cell.font=openpyxl.styles.Font(color='FFFFFF',bold=True)
w.save('Bakery.xlsx')
d=fitz.open();p=d.new_page();p.insert_text((54,90),'Willow Quay',fontsize=36);p.insert_text((54,140),'Tea, dates, cakes and chocolate',fontsize=22);d.save('Menu.pdf');d.save('Locked.pdf',encryption=fitz.PDF_ENCRYPT_AES_256,user_pw='view',owner_pw='owner')
write('Empty.txt','');write('Broken.pdf','%PDF-');write('Wrong.png','not a png')
write('Notes.md','Desert camping list\n\n• Two nights, six people\n• Water and firewood\n• Bread, eggs, dates\n• Sleeping bags')
write('Lantern.ts','export function lamp(bright: boolean) {\n    return bright ? "🌕" : "🌑"\n}')
write('Contact.vcf','BEGIN:VCARD\nFN:Salma Khalid\nEND:VCARD');write('Meeting.ics','BEGIN:VCALENDAR\nSUMMARY:Tea on the terrace\nDTSTART:20261231T151000Z\nEND:VCALENDAR');write('Received.eml','Subject: Winter opening\nFrom: Salma <salma@example.org>\n\nA lovely evening!')
write('Exhibit.stl','solid Cube\nfacet normal 0 0 1\nouter loop\nvertex 1 0 0\nvertex 0 1 0\nvertex -1 0 0\nendloop\nendfacet\nendsolid Cube')
write('Lantern.obj','v -1 0 1\nv 1 0 1\nv 1 0 -1\nv -1 0 -1\nv 0 2.1 0\nf 1 2 5\nf 2 3 5\nf 3 4 5\nf 4 1 5')
g={'asset':{'version':'2.0'},'buffers':[{'byteLength':36}],'bufferViews':[{'buffer':0,'byteLength':36}],'accessors':[{'bufferView':0,'componentType':5126,'count':3,'type':'VEC3','max':[1,1,0],'min':[-1,-1,0]}],'meshes':[{'primitives':[{'attributes':{'POSITION':0}}]}],'nodes':[{'mesh':0}],'scenes':[{'nodes':[0]}],'scene':0}
b=json.dumps(g).encode()
b+=b' '*((-len(b))%4)
pathlib.Path('Table.glb').write_bytes(struct.pack('<4sIII4s',b'glTF',2,len(b)+64,len(b),b'JSON')+b+struct.pack('<I4s9f',36,b'BIN\0',-1,-1,0,1,-1,0,0,1,0))
write('Sandbox.html','<!doctype html><title>File</title><h1>Welcome</h1>')
write('Wait.rtf','{\\rtf1\\ansi A day at the beach.}')
write('Rows.csv','name,date,quantity\nmenu,Friday,3')
write('Store.json','{"city":"Kuwait","items":["tea","dates"]}')
shutil.copy('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','Sample.ttf')
import subprocess,tempfile
def media(*args):
    subprocess.run(['ffmpeg','-y','-hide_banner','-loglevel','error',*args],check=True)
media('-f','lavfi','-i','testsrc=size=640x384:rate=12','-t','2','-pix_fmt','yuv420p','-c:v','libx264','-threads','1','Stage.mp4')
media('-f','lavfi','-i','sine=frequency=400:duration=1','-c:a','pcm_s16le','Note.wav')
media('-f','lavfi','-i','testsrc2=size=400x252','-frames:v','1','-threads','1','Photo.jpg')
media('-i','Note.wav','-i','Photo.jpg','-map','0:a','-map','1:v','-codec:v','copy','-id3v2_version','3','-metadata:s:v','title=Cover','-metadata:s:v','comment=Cover (front)','Sample.mp3')
for filename in ['Pictures.zip','Report.pages','Deck.key','Fees.numbers','Slides.pptx']:
 with zipfile.ZipFile(filename,'w') as z:
  z.write("Photo.jpg",'preview.jpg')
  z.write("Store.json")
write("Unsupported.h5","Sample")
if shutil.which("soffice"):
    with tempfile.TemporaryDirectory() as profile:
        for file,kind in [("Catering agreement.docx","odt"),("Catering agreement.docx","doc:MS Word 97"),("Winter opening.pptx","odp"),("Winter opening.pptx","ppt:MS PowerPoint 97"),("Bakery.xlsx","ods"),("Bakery.xlsx","xls:MS Excel 97")]:
            subprocess.run(["soffice","-env:UserInstallation="+pathlib.Path(profile).as_uri(),"--headless","--convert-to",kind,file],check=False)
# Exercise a mislabeled photo and a bare HEIC container, without a decoder.
shutil.copy("Photo.jpg","Wrong.heic")
pathlib.Path("Sample.heic").write_bytes(bytes.fromhex("000000186674797068656963000000006d69663168656963"))
