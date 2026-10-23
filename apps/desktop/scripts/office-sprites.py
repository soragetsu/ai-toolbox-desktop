#!/usr/bin/env python3
"""
办公室成人版（StudioScene）素材整理：从 Kenney 原包里挑出用到的等距渲染图，裁掉透明边，
并根据 OBJ 模型算出每张图里「模型原点」的像素位置和占地框，写成 studio-sprites.json。

用法：python3 apps/desktop/scripts/office-sprites.py <furniture-kit 解压目录> <nature-kit 解压目录>
原包下载：https://kenney.nl/assets/furniture-kit 、https://kenney.nl/assets/nature-kit （CC0）

投影（由 OBJ 与渲染图拟合，IoU≈0.95）：Furniture Kit 是 45° 俯角、每单位 146.47px；Nature Kit 是 30° 俯角（2:1）。
视角与模型旋转：NW=0°、SE=90°、SW=180°、NE=270°（绕 y 轴，x' = x·cos − z·sin，z' = x·sin + z·cos）。
"""
import json, math, os, shutil, sys
import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'renderer', 'src', 'assets', 'office')
VIEWS = {'NW': 0, 'SE': 1, 'SW': 2, 'NE': 3}

FURNITURE = '''desk deskCorner chairDesk computerScreen computerKeyboard laptop table chairCushion chairModernCushion
loungeSofa loungeChair loungeDesignSofa tableCoffee kitchenCabinet kitchenCoffeeMachine kitchenFridgeLarge kitchenSink
kitchenBar stoolBar kitchenMicrowave bookcaseOpen bookcaseClosedWide pottedPlant plantSmall1 plantSmall2 plantSmall3
lampRoundFloor lampSquareTable rugRectangle rugRounded rugRound rugDoormat sideTable trashcan coatRackStanding
cabinetTelevision speaker books benchCushion cardboardBoxClosed radio'''.split()
NATURE = '''tree_default tree_oak tree_fat tree_detailed tree_simple tree_pineRoundA tree_pineTallA plant_bush plant_bushLarge
plant_bushDetailed flower_redA flower_yellowA flower_purpleA grass grass_large rock_smallA rock_largeA crop_pumpkin
crop_carrot crop_turnip crops_cornStageD stump_round log_stack mushroom_red'''.split()
NATURE_VIEWS = ['SE']


def load_obj(path):
    return np.array([list(map(float, l.split()[1:4])) for l in open(path) if l.startswith('v ')])


def rot(a, r):
    c, s = round(math.cos(r * math.pi / 2)), round(math.sin(r * math.pi / 2))
    x, z = a[:, 0] * c - a[:, 2] * s, a[:, 0] * s + a[:, 2] * c
    return x, a[:, 1], z


def project(x, y, z, elev):
    t = math.radians(elev)
    return (x - z) * 0.70710678, (x + z) * 0.70710678 * math.sin(t) - y * math.cos(t)


def build(pack_dir, names, views, elev, out_dir, k_fixed=None):
    os.makedirs(out_dir, exist_ok=True)
    shutil.copy(os.path.join(pack_dir, 'License.txt'), os.path.join(out_dir, 'License.txt'))
    res = {}
    for n in names:
        a = load_obj(os.path.join(pack_dir, 'Models', 'OBJ format', n + '.obj'))
        for v in views:
            src = os.path.join(pack_dir, 'Isometric', '%s_%s.png' % (n, v))
            im = Image.open(src).convert('RGBA')
            bb = im.getbbox()
            im = im.crop(bb)
            x, y, z = rot(a, VIEWS[v])
            u, w = project(x, y, z, elev)
            k = k_fixed or (bb[2] - bb[0]) / (u.max() - u.min())
            # 裁剪后图片左上角 = 投影包围盒左上角 → 原点像素
            ox, oy = -u.min() * k, -w.min() * k
            fn = '%s_%s.png' % (n, v)
            im.save(os.path.join(out_dir, fn), optimize=True)
            res['%s_%s' % (n, v)] = {
                'w': im.width, 'h': im.height, 'ox': round(ox, 1), 'oy': round(oy, 1), 'k': round(k, 2),
                'box': [round(float(x.min()), 3), round(float(x.max()), 3), round(float(z.min()), 3), round(float(z.max()), 3), round(float(y.max()), 3)],
            }
    return res


def main():
    fk, nk = sys.argv[1], sys.argv[2]
    m = {}
    m['furniture'] = build(fk, FURNITURE, list(VIEWS), 45, os.path.join(OUT, 'kenney-furniture-kit'), k_fixed=146.47)
    m['nature'] = build(nk, NATURE, NATURE_VIEWS, 30, os.path.join(OUT, 'kenney-nature-kit'))
    with open(os.path.join(OUT, 'studio-sprites.json'), 'w') as f:
        json.dump(m, f, separators=(',', ':'), sort_keys=True)
    print('ok', sum(len(v) for v in m.values()), 'sprites')


if __name__ == '__main__':
    main()
