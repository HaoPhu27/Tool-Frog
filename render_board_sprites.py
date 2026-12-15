"""Bake the Hungry Frog Unity meshes into the editor's offline sprite set.

Run from this directory with Blender 4.5 in background mode:
  blender -b --factory-startup --python render_board_sprites.py -- 3
Omit the color ID to render the full palette. Xgame is accessed read-only.
"""

import math
import re
import sys
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import render_hungry_frog as source


def colors():
    result = {}
    for path in (Path(source.UNITY_ASSETS) / 'Data/Colors').glob('ColorMaterial *.asset'):
        data = path.read_text(encoding='utf-8-sig')
        match = re.search(r'^  color: \{r: ([^,]+), g: ([^,]+), b: ([^,]+),', data, re.M)
        if match:
            color_id = int(re.search(r'^  id: (\d+)', data, re.M)[1])
            result[color_id] = tuple(source.srgb_to_linear(float(c)) for c in match.groups())
    return result


def frog_mesh():
    bpy.ops.import_scene.fbx(filepath=source.FROG_FBX, use_anim=False)
    meshes = [obj for obj in bpy.context.selected_objects if obj.type == 'MESH']
    inactive = ('EyeLid', 'Cry', 'SleepLine', 'Gape', 'Tear', 'Tail')
    native = source.load_frog_native_mats()
    skin = source.make_material(bpy, 'Sprite skin', (0.2, 0.6, 0.1), 0.52)
    skin.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = .22
    active = []
    materials = {'FrogGreen': skin}
    for obj in meshes:
        if obj.name.startswith(inactive):
            obj.hide_render = True
            continue
        active.append(obj)
        for slot in obj.material_slots:
            name = slot.material.name.split('.')[0]
            if name not in materials:
                color = native.get(name, {}).get('_BaseColor', slot.material.diffuse_color)[:3]
                material = source.make_material(bpy, 'Sprite ' + name, color, 0.56)
                material.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = .2
                materials[name] = material
            slot.material = materials[name]
    return active, skin


def food_mesh():
    food = source.decode_unity_mesh(source.FOOD_ASSET)
    if source.meta_guid(source.FOOD_ASSET + '.meta') not in Path(source.UNITY_ASSETS, 'Prefabs/Gameplay/Food.prefab').read_text(encoding='utf-8'):
        raise RuntimeError('Food prefab does not reference the expected mesh.')
    attrs = food['attrs']
    attrs['position'] = [(x * .9, -z * .9, y) for x, y, z in attrs['position']]
    if 'normal' in attrs:
        attrs['normal'] = [(n[0] / .9, -n[2] / .9, n[1]) for n in attrs['normal']]
    objects = source.import_unity_mesh(bpy, food, (1, 1, 1))
    material = objects[0].data.materials[0]
    shader = material.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Roughness'].default_value = .53
    shader.inputs['Coat Weight'].default_value = 0
    shader.inputs['Specular IOR Level'].default_value = .23
    return objects, material


def frame(objects):
    bpy.context.view_layer.update()
    coords = source.world_points(objects)
    elevation = math.radians(56)
    offset = Vector((0, -math.cos(elevation), math.sin(elevation)))
    camera = bpy.data.objects.new('Sprite camera', bpy.data.cameras.new('Sprite camera'))
    bpy.context.collection.objects.link(camera)
    camera.rotation_euler = (-offset).to_track_quat('-Z', 'Y').to_euler()
    basis = camera.rotation_euler.to_matrix()
    points = [basis.transposed() @ point for point in coords]
    low = Vector(tuple(min(p[i] for p in points) for i in range(3)))
    high = Vector(tuple(max(p[i] for p in points) for i in range(3)))
    center = basis @ ((low + high) / 2)
    camera.location = center + offset * 4
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = max(high.x - low.x, high.y - low.y) * 1.10
    bpy.context.scene.camera = camera
    for name, xyz, power, size in (
        ('Key', (-2.3, -3, 4.5), 375, 4.6),
        ('Fill', (2.8, -2.8, 2), 205, 4.5),
        ('Rim', (1, 3, 3.5), 145, 4),
    ):
        lamp = bpy.data.lights.new(name, 'AREA')
        lamp.energy, lamp.size = power, size
        obj = bpy.data.objects.new(name, lamp)
        bpy.context.collection.objects.link(obj)
        obj.location = center + Vector(xyz)
        obj.rotation_euler = (center - obj.location).to_track_quat('-Z', 'Y').to_euler()


def bake():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    palette = colors()
    ids = [int(value) for value in args] if args else sorted(palette)
    output = ROOT / '.board-sprites'
    output.mkdir(exist_ok=True)
    for name, load in [('frog', frog_mesh), ('food', food_mesh)]:
        source.reset_scene(bpy)
        source.configure_render(bpy, 144, 12, False)
        bpy.context.scene.view_settings.view_transform = 'AgX'
        objects, material = load()
        frame(objects)
        base = material.node_tree.nodes.get('Principled BSDF').inputs['Base Color']
        for index in ids:
            base.default_value = (*palette[index], 1)
            source.render_png(str(output / f'{name}-{index}.png'))


if __name__ == '__main__':
    bake()
