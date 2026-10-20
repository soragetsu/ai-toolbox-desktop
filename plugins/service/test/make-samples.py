"""生成客服导入测试样本：docx（python-docx）与 pdf（reportlab，内置 CID 中文字体）。用法：python3 make-samples.py <目录>"""
import sys, os
from docx import Document
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont

out = sys.argv[1]
d = Document()
d.add_heading('售后政策', level=1)
d.add_paragraph('本店支持七天无理由退换货，商品需保持完好、不影响二次销售。')
d.add_paragraph('质量问题由我们承担来回运费，非质量问题运费由买家承担。')
t = d.add_table(rows=2, cols=2)
t.cell(0, 0).text = '保修期'
t.cell(0, 1).text = '一年'
t.cell(1, 0).text = '发票'
t.cell(1, 1).text = '支持开具电子发票'
d.save(os.path.join(out, '售后政策.docx'))

from reportlab.pdfbase.ttfonts import TTFont
FONT = os.environ.get('CJK_TTF', '/usr/share/fonts/google-droid-sans-fonts/DroidSansFallbackFull.ttf')
pdfmetrics.registerFont(TTFont('CJK', FONT))
c = canvas.Canvas(os.path.join(out, '物流说明.pdf'))
c.setFont('CJK', 14)
c.drawString(72, 760, '物流说明')
c.drawString(72, 730, '下单后四十八小时内发货，默认发顺丰快递，偏远地区发邮政。')
c.drawString(72, 705, '江浙沪包邮，其他地区满九十九元包邮。')
c.showPage()
c.setFont('CJK', 14)
c.drawString(72, 760, '第二页：海外订单暂不支持配送。')
c.save()

# 未嵌入字体的中文 PDF（pdf.js 缺 CMap 时提取为乱码），用于验证给出明确提示
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
c = canvas.Canvas(os.path.join(out, '未嵌入字体.pdf'))
c.setFont('STSong-Light', 14)
c.drawString(72, 760, '这是一份没有嵌入字体的中文文档，用于测试乱码检测。')
c.save()
