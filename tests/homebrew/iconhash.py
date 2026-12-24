# Texture pack hash of a save icon: python3 iconhash.py ICON0.PNG
import sys, xxhash
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA'); w, h = im.size
p2 = lambda v: 1 << (v - 1).bit_length()
size = (w * p2(h) + p2(w) - w) * 4
print('%016x%08x' % (0, xxhash.xxh64(im.tobytes().ljust(size, b'\0'), 0xBACD7814).intdigest() & 0xffffffff))
