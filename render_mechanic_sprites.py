"""Bake original Unity mechanic models with editor lighting; Xgame is read-only.

Run with Blender: blender -b --python render_mechanic_sprites.py -- [names...]
"""

import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import render_hungry_frog as source
from render_board_sprites import frame

ASSETS = Path(source.UNITY_ASSETS)
BUS = 'Art/Mechanics/Bus/Models/Mechanic/'
SAND = 'Art/Mechanics/Sand/'

# Use the mesh and texture that each corresponding Unity prefab references.
# Some Unity materials are bespoke shaders; these renders use soft studio lighting.
MODELS = {
    'hidden': [('Meshes/Board/crateMesh.asset', None, '#b49958')],
    'ice': [('../_XGFrame/Game/VFX/Meshes/ice.mesh', BUS + 'Ice/T_Ice.png', '#91d9f4')],
    'barrel': [('Art/Mechanics/Barrel/Box.fbx', 'Art/Mechanics/Barrel/T_Box.png', '#ae743d')],
    'bigBox': [(BUS + 'Barrel/BoxX.fbx', BUS + 'Barrel/BoxX.png', '#a27545')],
    'lock': [(BUS + 'Lock&Key/Model/Lock.fbx', BUS + 'Lock&Key/Texture/T_Lock.png', '#ad8d58')],
    'key': [(BUS + 'Lock&Key/Model/Key.fbx', BUS + 'Lock&Key/Texture/T_Key.png', '#ebc456')],
    'pipe': [(BUS + 'Pipe/new/Tunel.fbx', BUS + 'Pipe/new/T_Tunel_BaseColor.png', '#6282a1')],
    'glassPipe': [(BUS + 'Pipe/new/Tunel.fbx', BUS + 'Pipe/new/T_GlassTunel_BaseColor.png', '#7fb8cf')],
    'expandBox': [(BUS + 'magic_box/Magic_box.fbx', BUS + 'magic_box/T_magic_box.png', '#7664a3')],
    'bombWall': [(SAND + 'Models/BombWall/Wall_Bomb.fbx', SAND + 'Models/BombWall/Wall_Bomb.png', '#77747a')],
    'bombWallBomb': [(SAND + 'Models/BombWall/Wall_Bomb.fbx', SAND + 'Models/BombWall/Wall_Bomb.png', '#77747a')],
    'rocket': [(SAND + 'Model/Mechanic/Missile/Missile.fbx', SAND + 'Model/Mechanic/Missile/Missile.png', '#bd6750')],
    'curtain': [(BUS + 'Curtain/new/Rig_Rem_2.fbx', BUS + 'Curtain/new/T_Curtain.png', '#767b45')],
    'elevator': [('Meshes/Board/Frame.asset', None, '#687d88'), ('Meshes/Board/DoorA.asset', None, '#788790'), ('Meshes/Board/DoorB.asset', None, '#87949e')],
    'connect': [(BUS + 'Connect/Connect.fbx', BUS + 'Connect/T_Connect_BC.png', '#a27951')],
}


def load_model(model, texture, color, style):
    path = ASSETS / model
    rgb = tuple(source.srgb_to_linear(int(color[i:i + 2], 16) / 255) for i in (1, 3, 5))
    if path.suffix.lower() == '.fbx':
        previous = set(bpy.data.objects)
        bpy.ops.import_scene.fbx(filepath=str(path), use_anim=False)
        meshes = [obj for obj in bpy.data.objects if obj not in previous and obj.type == 'MESH']
        if style == 'bombWall':
            for obj in meshes:
                if obj.name == 'Bomb':
                    obj.hide_render = True
            meshes = [obj for obj in meshes if not obj.hide_render]
    else:
        decoded = source.decode_unity_mesh(str(path), require_readable=False)
        attrs = decoded['attrs']
        for channel in ('position', 'normal'):
            if channel in attrs:
                attrs[channel] = [(v[0], -v[2], v[1]) for v in attrs[channel]]
        meshes = source.import_unity_mesh(bpy, decoded, rgb)

    material = source.make_material(bpy, path.stem + ' editor', rgb, .61)
    shader = material.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Specular IOR Level'].default_value = .24
    if texture:
        image = material.node_tree.nodes.new('ShaderNodeTexImage')
        image.image = bpy.data.images.load(str(ASSETS / texture), check_existing=True)
        material.node_tree.links.new(image.outputs['Color'], shader.inputs['Base Color'])
    if style == 'ice':
        shader.inputs['Alpha'].default_value = .63
    for mesh in meshes:
        mesh.data.materials.clear()
        mesh.data.materials.append(material)
    return meshes


def normalize(meshes):
    bpy.context.view_layer.update()
    points = source.world_points(meshes)
    lo = Vector(tuple(min(v[i] for v in points) for i in range(3)))
    hi = Vector(tuple(max(v[i] for v in points) for i in range(3)))
    group = Matrix.Scale(1 / max(hi - lo), 4) @ Matrix.Translation(-(lo + hi) / 2)
    transforms = [(obj, obj.matrix_world.copy()) for obj in meshes]
    for obj, matrix in transforms:
        obj.parent = None
        obj.matrix_world = group @ matrix


def bake():
    names = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    output = ROOT / '.mechanic-sprites'
    output.mkdir(exist_ok=True)
    for name in names or MODELS:
        source.reset_scene(bpy)
        source.configure_render(bpy, 160, 16, False)
        bpy.context.scene.view_settings.view_transform = 'AgX'
        meshes = [obj for spec in MODELS[name] for obj in load_model(*spec, name)]
        if not meshes:
            raise RuntimeError(f'No mesh available for {name}')
        normalize(meshes)
        frame(meshes)
        source.render_png(str(output / f'{name}.png'))


if __name__ == '__main__':
    bake()
