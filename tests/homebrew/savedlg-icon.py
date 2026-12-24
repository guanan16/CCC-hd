# Own drawing for the save dialog test: a 144x80 icon and the same drawing at eight times the size.
import io, sys
from PIL import Image, ImageDraw
def draw(k, size):
    im = Image.new('RGBA', size, (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rectangle((0, 0, 144*k-1, 80*k-1), fill=(20, 40, 90, 255))
    d.ellipse((12*k, 12*k, 68*k, 68*k), outline=(255, 180, 40, 255), width=4*k)
    for i in range(8): d.line((80*k, (10+8*i)*k, 136*k, (12+7*i)*k), fill=(240, 240, 255, 255), width=k)
    return im
draw(1, (144, 80)).save('icon0.png')
draw(8, (2048, 1024)).save('icon-hd.png')
b = open('icon0.png', 'rb').read()
open('icon0.h', 'w').write('static unsigned char icon0[] __attribute__((aligned(16))) = {' + ','.join(map(str, b)) + '};\n')
