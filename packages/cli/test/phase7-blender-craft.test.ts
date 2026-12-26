import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import { createExec } from '../src/ffmpeg/run.js';
import { resolveFfmpeg, resolveFfprobe } from '../src/ffmpeg/resolve.js';
import { renderVfx } from '../src/commands/vfx.js';
import {
  BLENDER_VFX_DRIVER_SCRIPT,
  VFX_PRESETS,
  vfxJobConfigSchema,
} from '../src/vfx/blender.js';

const temps: string[] = [];

async function makeTempDir(prefix = 'bayaan-p7-vfx-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function findPython3(): Promise<string | null> {
  for (const cand of ['python3', 'python']) {
    const res = await execa(cand, ['--version'], { reject: false });
    const out = `${res.stdout}\n${res.stderr}`;
    if (res.exitCode === 0 && /Python 3\./i.test(out)) return cand;
  }
  return null;
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const MOCK_BPY_P7 = `import json, os

VER_STR = os.environ.get("MOCK_BLENDER_VER", "5.0.1")
VER_TUPLE = tuple(int(p) for p in VER_STR.split("."))
IS_V5 = VER_TUPLE >= (5, 0, 0)
GPU_BACKEND = os.environ.get("MOCK_GPU_BACKEND", "")
FAIL_EEVEE_HEADLESS = os.environ.get("MOCK_FAIL_EEVEE_HEADLESS", "0") == "1"

class Socket:
    def __init__(self, name, stype="VALUE", default=0.0, allowed=None):
        self.name = name
        self.type = stype
        self._allowed = allowed
        self._default_value = default
    @property
    def default_value(self):
        return self._default_value
    @default_value.setter
    def default_value(self, value):
        if self._allowed is not None and value not in self._allowed:
            raise TypeError(f'enum "{value}" not found in {self._allowed}')
        self._default_value = value

class SocketList:
    def __init__(self, sockets):
        self._list = list(sockets)
    def __contains__(self, name):
        return any(s.name == name for s in self._list)
    def __getitem__(self, key):
        if isinstance(key, int):
            return self._list[key]
        for s in self._list:
            if s.name == key:
                return s
        raise KeyError(key)
    def __iter__(self):
        return iter(self._list)

class ImageUser:
    def __init__(self):
        self.frame_duration = 1
        self.frame_start = 1
        self.frame_offset = 0
        self.use_cyclic = False
        self.use_auto_refresh = False

class Node:
    def __init__(self, bl_idname):
        self.bl_idname = bl_idname
        self.name = bl_idname
        self.operation = ""
        self.use_clamp = False
        self.data_type = "FLOAT"
        self.blend_type = "MIX"
        if bl_idname == "Principled BSDF":
            self.inputs = SocketList([
                Socket("Base Color", "RGBA", (1, 1, 1, 1)),
                Socket("Metallic", "VALUE", 0.0),
                Socket("Roughness", "VALUE", 0.5),
                Socket("Coat Weight", "VALUE", 0.0),
                Socket("Emission Color", "RGBA", (0, 0, 0, 1)),
                Socket("Emission Strength", "VALUE", 0.0),
            ])
            self.outputs = SocketList([Socket("BSDF", "SHADER")])
        elif bl_idname == "ShaderNodeBackground":
            self.inputs = SocketList([Socket("Color", "RGBA"), Socket("Strength", "VALUE", 1.0)])
            self.outputs = SocketList([Socket("Background", "SHADER")])
        elif bl_idname in ("ShaderNodeOutputWorld", "ShaderNodeOutputMaterial"):
            self.inputs = SocketList([Socket("Surface", "SHADER")])
            self.outputs = SocketList([])
        elif bl_idname == "ShaderNodeEmission":
            self.inputs = SocketList([Socket("Color", "RGBA"), Socket("Strength", "VALUE", 1.0)])
            self.outputs = SocketList([Socket("Emission", "SHADER")])
        elif bl_idname == "ShaderNodeTexImage":
            self.image = None
            self.image_user = ImageUser()
            self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Color", "RGBA")])
        elif bl_idname == "CompositorNodeImage":
            self.image = None
            self.image_user = ImageUser()
            self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeRLayers":
            self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Image", "RGBA"), Socket("Alpha", "VALUE")])
        elif bl_idname == "CompositorNodeScale":
            if IS_V5:
                self.inputs = SocketList([
                    Socket("Image", "RGBA"),
                    Socket("Type", "MENU", "Relative", ("Relative", "Absolute", "Scene Size", "Render Size")),
                    Socket("Frame Type", "MENU", "Stretch", ("Stretch", "Fit", "Crop")),
                ])
            else:
                self.space = "RELATIVE"
                self.frame_method = "STRETCH"
                self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeGlare":
            if IS_V5:
                self.inputs = SocketList([
                    Socket("Image", "RGBA"),
                    Socket("Type", "MENU", "Streaks", ("Bloom", "Ghosts", "Streaks", "Fog Glow", "Simple Star", "Sun Beams", "Kernel")),
                    Socket("Quality", "MENU", "Medium", ("High", "Medium", "Low")),
                    Socket("Strength", "VALUE", 1.0),
                    Socket("Threshold", "VALUE", 1.0),
                    Socket("Size", "VALUE", 0.5),
                ])
                self.outputs = SocketList([Socket("Image", "RGBA"), Socket("Glare", "RGBA")])
            else:
                self.glare_type = "STREAKS"
                self.quality = "MEDIUM"
                self.mix = 0.0
                self.threshold = 1.0
                self.size = 7
                self.inputs = SocketList([Socket("Image", "RGBA")])
                self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeSeparateColor":
            self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Red", "VALUE"), Socket("Green", "VALUE"), Socket("Blue", "VALUE"), Socket("Alpha", "VALUE")])
        elif bl_idname in ("ShaderNodeMath", "CompositorNodeMath"):
            self.inputs = SocketList([Socket("Value", "VALUE", 0.0), Socket("Value", "VALUE", 0.0)])
            self.outputs = SocketList([Socket("Value", "VALUE")])
        elif bl_idname == "CompositorNodeSetAlpha":
            if IS_V5:
                self.inputs = SocketList([
                    Socket("Image", "RGBA"),
                    Socket("Alpha", "VALUE", 1.0),
                    Socket("Type", "MENU", "Apply Mask", ("Apply Mask", "Replace Alpha")),
                ])
            else:
                self.mode = "APPLY"
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Alpha", "VALUE", 1.0)])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeLensdist":
            if IS_V5:
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Fit", "BOOLEAN"), Socket("Dispersion", "VALUE")])
            else:
                self.use_fit = False
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Dispersion", "VALUE")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeEllipseMask":
            if IS_V5:
                self.inputs = SocketList([Socket("Size", "VECTOR", (0.5, 0.5))])
            else:
                self.width = 0.5
                self.height = 0.5
                self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Mask", "VALUE")])
        elif bl_idname == "CompositorNodeBlur":
            if IS_V5:
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Size", "VECTOR", (0.0, 0.0))])
            else:
                self.use_relative = False
                self.factor_x = 0.0
                self.factor_y = 0.0
                self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "ShaderNodeMix":
            self.inputs = SocketList([
                Socket("Factor", "VALUE", 0.5),
                Socket("A", "VALUE", 0.0),
                Socket("B", "VALUE", 0.0),
                Socket("A", "RGBA", (0, 0, 0, 1)),
                Socket("B", "RGBA", (0, 0, 0, 1)),
            ])
            self.outputs = SocketList([Socket("Result", "VALUE"), Socket("Result", "RGBA")])
        elif bl_idname == "CompositorNodeMixRGB":
            self.inputs = SocketList([Socket("Fac", "VALUE", 0.5), Socket("Image", "RGBA"), Socket("Image2", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname in ("NodeGroupOutput", "CompositorNodeComposite"):
            self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([])
        else:
            self.inputs = SocketList([])
            self.outputs = SocketList([])

class NodeCollection:
    def __init__(self, initial=None):
        self._nodes = list(initial or [])
    def new(self, bl_idname):
        n = Node(bl_idname)
        self._nodes.append(n)
        return n
    def clear(self):
        self._nodes.clear()
    def get(self, name):
        for n in self._nodes:
            if n.name == name:
                return n
        return None
    def __iter__(self):
        return iter(self._nodes)

class LinkCollection:
    def __init__(self):
        self.links = []
    def new(self, out_s, in_s):
        self.links.append((out_s, in_s))

class TreeInterface:
    def __init__(self):
        self.sockets = []
    def new_socket(self, name, in_out, socket_type):
        self.sockets.append((name, in_out, socket_type))

class NodeTree:
    def __init__(self, name="Tree", initial_nodes=None):
        self.name = name
        self.nodes = NodeCollection(initial_nodes)
        self.links = LinkCollection()
        self.interface = TreeInterface()

class Material:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = NodeTree(name, [Node("Principled BSDF")])

class Modifier:
    def __init__(self, name, mtype):
        self.name = name
        self.type = mtype
        self.width = 0.0
        self.segments = 1

class ModifierList:
    def __init__(self):
        self.items = []
    def new(self, name, type):
        m = Modifier(name, type)
        self.items.append(m)
        return m

class Constraint:
    def __init__(self, ctype):
        self.type = ctype
        self.target = None
        self.track_axis = ""
        self.up_axis = ""

class ConstraintList:
    def __init__(self):
        self.items = []
    def new(self, type):
        c = Constraint(type)
        self.items.append(c)
        return c

class CurveData:
    def __init__(self, name):
        self.name = name
        self.body = ""
        self.align_x = "LEFT"
        self.align_y = "TOP"
        self.space_character = 1.0
        self.extrude = 0.0
        self.bevel_depth = 0.0
        self.bevel_resolution = 0
        self.materials = []

class MeshData:
    def __init__(self, name):
        self.name = name
        self.materials = []

class LightData:
    def __init__(self, name, ltype):
        self.name = name
        self.type = ltype
        self.energy = 10.0
        self.size = 1.0
        self.size_y = 1.0
        self.shape = "SQUARE"
        self.color = (1.0, 1.0, 1.0)

class CameraData:
    def __init__(self, name):
        self.name = name
        self.lens = 50.0

class BpyObject:
    def __init__(self, name, object_data):
        self.name = name
        self.data = object_data
        self.location = (0.0, 0.0, 0.0)
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.scale = (1.0, 1.0, 1.0)
        self.dimensions = (4.0, 1.2, 0.3) if isinstance(object_data, CurveData) else (1.0, 1.0, 1.0)
        self.visible_camera = True
        self.constraints = ConstraintList()
        self.modifiers = ModifierList()
        self.keyframes = []
    def keyframe_insert(self, data_path, frame):
        self.keyframes.append((data_path, frame, self.location))

class ObjectCollection:
    def __init__(self):
        self.items = []
    def link(self, obj):
        self.items.append(obj)

class SceneCollection:
    def __init__(self):
        self.objects = ObjectCollection()

class EnumItem:
    def __init__(self, identifier):
        self.identifier = identifier

class BlRnaProp:
    def __init__(self, ids):
        self.enum_items = [EnumItem(i) for i in ids]

class BlRna:
    def __init__(self, ids):
        self.properties = {"engine": BlRnaProp(ids)}

class ImageSettings:
    def __init__(self):
        if IS_V5:
            self.media_type = "IMAGE"
        self.color_management = "FOLLOW_SCENE"
        self.file_format = "PNG"
        self.color_mode = "RGB"
        self.color_depth = "8"

class RenderSettings:
    def __init__(self):
        # Simulate real Blender 5.0 where static enum_items only exposes BLENDER_EEVEE while CYCLES is a RenderEngine subclass!
        engines = ("BLENDER_EEVEE",) if IS_V5 else ("BLENDER_EEVEE_NEXT", "CYCLES")
        self.bl_rna = BlRna(engines)
        self.engine = engines[0]
        self.resolution_x = 1920
        self.resolution_y = 1080
        self.resolution_percentage = 100
        self.fps = 30
        self.fps_base = 1.0
        self.film_transparent = False
        self.use_compositing = False
        self.use_multiview = False
        self.use_border = False
        self.use_crop_to_border = False
        self.use_placeholder = False
        self.use_overwrite = True
        self.filepath = ""
        self.use_file_extension = True
        self.image_settings = ImageSettings()

class CyclesSettings:
    def __init__(self):
        self.samples = 32
        self.device = "CPU"
        self.use_denoising = False

class EeveeSettings:
    def __init__(self):
        self.taa_render_samples = 64

class ViewSettings:
    def __init__(self):
        self.view_transform = "Standard"
        self.look = "None"
        self.exposure = 0.0

class Scene:
    def __init__(self):
        self.render = RenderSettings()
        self.cycles = CyclesSettings()
        self.eevee = EeveeSettings()
        self.view_settings = ViewSettings()
        self.collection = SceneCollection()
        self.world = None
        self.camera = None
        self.frame_start = 1
        self.frame_end = 10
        self.frame_step = 1
        if IS_V5:
            self.compositing_node_group = None
        else:
            self.use_nodes = False
            self.node_tree = NodeTree("Comp")

class CyclesDevice:
    def __init__(self, dtype):
        self.type = dtype
        self.use = False

class CyclesPrefs:
    def __init__(self):
        self.compute_device_type = "NONE"
        self.devices = []
        self.probed = []
    def get_devices(self):
        self.probed.append(self.compute_device_type)
        if GPU_BACKEND and self.compute_device_type == GPU_BACKEND:
            self.devices = [CyclesDevice("CPU"), CyclesDevice(GPU_BACKEND)]
        else:
            self.devices = [CyclesDevice("CPU")]

class CyclesAddon:
    def __init__(self):
        self.preferences = CyclesPrefs()

class Preferences:
    def __init__(self):
        self.addons = {"cycles": CyclesAddon()}

class ViewLayer:
    def update(self):
        pass

class Context:
    def __init__(self):
        self.scene = Scene()
        self.active_object = None
        self.preferences = Preferences()
        self.view_layer = ViewLayer()

context = Context()

class RenderEngine:
    pass

class CyclesRenderEngine(RenderEngine):
    bl_idname = "CYCLES"

class Types:
    RenderEngine = RenderEngine

types = Types()

class App:
    version = VER_TUPLE
app = App()

class WorldData:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = NodeTree(name)

class Image:
    def __init__(self, filepath):
        self.filepath = filepath
        self.source = "MOVIE" if filepath.lower().endswith((".mp4", ".mov", ".webm")) else "FILE"
        self.size = (640, 360)
        self.frame_duration = 12

class Data:
    class worlds:
        @staticmethod
        def new(name): return WorldData(name)
    class curves:
        @staticmethod
        def new(type, name): return CurveData(name)
    class objects:
        @staticmethod
        def new(name, object_data): return BpyObject(name, object_data)
    class materials:
        @staticmethod
        def new(name): return Material(name)
    class lights:
        @staticmethod
        def new(name, type): return LightData(name, type)
    class cameras:
        @staticmethod
        def new(name): return CameraData(name)
    class images:
        @staticmethod
        def load(filepath, check_existing=True): return Image(filepath)
    class node_groups:
        @staticmethod
        def new(name, gtype): return NodeTree(name)
data = Data()

render_attempts = []

class Ops:
    class wm:
        @staticmethod
        def read_factory_settings(use_empty=True):
            context.scene = Scene()
    class mesh:
        @staticmethod
        def primitive_plane_add(**kwargs):
            obj = BpyObject("Plane", MeshData("Plane"))
            context.scene.collection.objects.link(obj)
            context.active_object = obj
        @staticmethod
        def primitive_cube_add(**kwargs):
            obj = BpyObject("Cube", MeshData("Cube"))
            context.scene.collection.objects.link(obj)
            context.active_object = obj
    class object:
        @staticmethod
        def transform_apply(**kwargs):
            pass
    class render:
        @staticmethod
        def render(animation=False):
            s = context.scene
            render_attempts.append(s.render.engine)
            if FAIL_EEVEE_HEADLESS and s.render.engine != "CYCLES":
                raise RuntimeError("Unable to open a display (headless EGL failure)")
            comp_tree = getattr(s, "compositing_node_group", None) if IS_V5 else getattr(s, "node_tree", None)
            nodes_summary = []
            if comp_tree is not None:
                for n in comp_tree.nodes:
                    entry = {"id": n.bl_idname}
                    if n.bl_idname == "CompositorNodeGlare":
                        entry["type"] = n.inputs["Type"].default_value if "Type" in n.inputs else getattr(n, "glare_type", None)
                        entry["quality"] = n.inputs["Quality"].default_value if "Quality" in n.inputs else getattr(n, "quality", None)
                    if n.bl_idname == "CompositorNodeSetAlpha":
                        entry["type"] = n.inputs["Type"].default_value if "Type" in n.inputs else getattr(n, "mode", None)
                    if n.bl_idname in ("ShaderNodeMath", "CompositorNodeMath"):
                        entry["operation"] = n.operation
                        entry["use_clamp"] = n.use_clamp
                        entry["arg1"] = n.inputs[1].default_value
                    nodes_summary.append(entry)
            lights = []
            curves = []
            camera = None
            for o in s.collection.objects.items:
                if isinstance(o.data, LightData):
                    lights.append({"name": o.name, "energy": o.data.energy, "visible_camera": o.visible_camera})
                elif isinstance(o.data, CurveData):
                    curves.append({"name": o.name, "body": o.data.body, "space_character": o.data.space_character})
                elif isinstance(o.data, CameraData):
                    camera = {"lens": o.data.lens, "keyframes": [(k[1], list(k[2])) for k in o.keyframes]}
            prefs = context.preferences.addons["cycles"].preferences
            summary = {
                "renderAttempts": render_attempts,
                "engine": s.render.engine,
                "cyclesDevice": s.cycles.device,
                "computeDeviceType": prefs.compute_device_type,
                "probedBackends": prefs.probed,
                "exposure": s.view_settings.exposure,
                "useCompositing": s.render.use_compositing,
                "filmTransparent": s.render.film_transparent,
                "nodes": nodes_summary,
                "lights": lights,
                "curves": curves,
                "camera": camera,
            }
            out_json = os.environ.get("MOCK_BPY_SUMMARY")
            if out_json:
                with open(out_json, "w", encoding="utf-8") as fh:
                    json.dump(summary, fh, indent=2)
ops = Ops()
`;

describe('Phase 7 — Blender craft: device-stage, title-3d, filmic-grade exposure & GPU/engine selection (bayaan-f5s.2 / f5s.3)', () => {
  it('validates tracking, exposure, and renderEngine on vfxJobConfigSchema and documents them in VFX_PRESETS', () => {
    const valid = vfxJobConfigSchema.parse({
      mode: 'preset',
      preset: 'title-3d',
      framesDir: '/tmp/frames',
      width: 1920,
      height: 1080,
      fps: 30,
      frameStart: 1,
      frameEnd: 30,
      transparent: true,
      engine: 'cycles',
      renderEngine: 'cycles',
      tracking: 1.25,
      exposure: 0.4,
    });
    expect(valid.tracking).toBe(1.25);
    expect(valid.exposure).toBe(0.4);
    expect(valid.renderEngine).toBe('cycles');

    expect(() => vfxJobConfigSchema.parse({ ...valid, tracking: 0.4 })).toThrow();
    expect(() => vfxJobConfigSchema.parse({ ...valid, tracking: 3.1 })).toThrow();
    expect(() => vfxJobConfigSchema.parse({ ...valid, exposure: -3.5 })).toThrow();
    expect(() => vfxJobConfigSchema.parse({ ...valid, exposure: 3.5 })).toThrow();
    expect(() => vfxJobConfigSchema.parse({ ...valid, renderEngine: 'octane' })).toThrow();

    const titlePreset = VFX_PRESETS.find((p) => p.id === 'title-3d');
    const stagePreset = VFX_PRESETS.find((p) => p.id === 'device-stage');
    const filmicPreset = VFX_PRESETS.find((p) => p.id === 'filmic-grade');
    expect(titlePreset?.parameters).toContain('--tracking');
    expect(titlePreset?.parameters).toContain('--render-engine');
    expect(stagePreset?.parameters).toContain('--render-engine');
    expect(filmicPreset?.parameters).toContain('--exposure');
  });

  it('auto-enables transparent=true for title-3d .mov (respecting transparent: false override) and busts --cache on tracking, exposure, and renderEngine', async () => {
    const dir = await makeTempDir();
    await mkdir(path.join(dir, 'out'), { recursive: true });
    const fakeBlender = path.join(dir, 'fake-blender');
    await writeFile(fakeBlender, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(fakeBlender, 0o755);

    const ffmpeg = await resolveFfmpeg();
    const ffprobe = await resolveFfprobe();
    const realExec = createExec();
    let blenderCalls = 0;
    const capturedConfigs: Array<Record<string, unknown>> = [];

    const mockExec: typeof realExec = async (file, args, opts) => {
      if (file === fakeBlender) {
        if (args.includes('--version')) {
          return { exitCode: 0, stdout: 'Blender 5.0.1\n', stderr: '' };
        }
        blenderCalls++;
        const cfgIdx = args.indexOf('--bayaan-config');
        const cfg = JSON.parse(await readFile(args[cfgIdx + 1]!, 'utf8')) as Record<string, unknown>;
        capturedConfigs.push(cfg);
        const framesDir = String(cfg.framesDir);
        const start = Number(cfg.frameStart);
        const end = Number(cfg.frameEnd);
        for (let f = start; f <= end; f++) {
          const png = path.join(framesDir, `frame_${String(f).padStart(6, '0')}.png`);
          const vf = cfg.transparent
            ? 'format=rgba,geq=r=40:g=180:b=255:a=if(lt(X\\,W/2)\\,255\\,0)'
            : 'format=rgb24';
          await realExec(ffmpeg.path, [
            '-v', 'error', '-nostdin', '-y',
            '-f', 'lavfi', '-i', `color=c=0x102040:s=${cfg.width}x${cfg.height}:d=0.04:r=15`,
            '-vf', vf,
            '-frames:v', '1', png,
          ]);
        }
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      }
      return realExec(file, args, opts);
    };

    const deps = {
      cwd: dir,
      exec: mockExec,
      env: { ...process.env, BAYAAN_BLENDER: fakeBlender },
      engineDetect: { env: { BAYAAN_BLENDER: fakeBlender } },
    };

    // 1. title-3d + .mov without transparent flag -> auto-transparent ProRes 4444!
    const autoMov = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'MONOLITH',
        material: 'emissive',
        tracking: '1.25',
        cache: true,
        width: '160',
        height: '90',
        fps: '15',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/auto-alpha.mov',
      },
      deps,
    );
    expect(autoMov.transparent).toBe(true);
    expect(autoMov.cached).toBe(false);
    expect(autoMov.engine).toBe('cycles');
    expect(blenderCalls).toBe(1);
    expect(capturedConfigs[0]?.transparent).toBe(true);
    expect(capturedConfigs[0]?.tracking).toBe(1.25);
    expect(capturedConfigs[0]?.renderEngine).toBe('cycles');
    const probeAuto = await realExec(ffprobe.path, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-print_format', 'json',
      path.join(dir, 'out/auto-alpha.mov'),
    ]);
    expect(JSON.parse(probeAuto.stdout).streams[0].codec_name).toBe('prores');

    // 2. Explicit transparent: false override on title-3d .mov -> opaque H.264!
    const explicitOpaque = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'MONOLITH',
        transparent: false,
        width: '160',
        height: '90',
        fps: '15',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/explicit-opaque.mov',
      },
      deps,
    );
    expect(explicitOpaque.transparent).toBe(false);
    expect(blenderCalls).toBe(2);
    const probeOpaque = await realExec(ffprobe.path, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-print_format', 'json',
      path.join(dir, 'out/explicit-opaque.mov'),
    ]);
    expect(JSON.parse(probeOpaque.stdout).streams[0].codec_name).toBe('h264');

    // 3. Same params with --cache -> cache hit (blenderCalls stays 2)!
    const cachedHit = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'MONOLITH',
        material: 'emissive',
        tracking: '1.25',
        cache: true,
        width: '160',
        height: '90',
        fps: '15',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/auto-alpha-cached.mov',
      },
      deps,
    );
    expect(cachedHit.cached).toBe(true);
    expect(blenderCalls).toBe(2);

    // 4. Changing --tracking busts cache!
    const trackingBust = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'MONOLITH',
        material: 'emissive',
        tracking: '1.6',
        cache: true,
        width: '160',
        height: '90',
        fps: '15',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/tracking-bust.mov',
      },
      deps,
    );
    expect(trackingBust.cached).toBe(false);
    expect(blenderCalls).toBe(3);

    // 5. Changing --render-engine busts cache!
    const engineBust = await renderVfx(
      {
        project: dir,
        preset: 'title-3d',
        text: 'MONOLITH',
        material: 'emissive',
        tracking: '1.6',
        renderEngine: 'eevee',
        cache: true,
        width: '160',
        height: '90',
        fps: '15',
        fromFrame: '1',
        toFrame: '2',
        out: 'out/engine-bust.mov',
      },
      deps,
    );
    expect(engineBust.cached).toBe(false);
    expect(engineBust.engine).toBe('eevee');
    expect(blenderCalls).toBe(4);
    expect(capturedConfigs[3]?.renderEngine).toBe('eevee');

    // 6. Changing --exposure busts cache on filmic-grade!
    const inputVid = path.join(dir, 'in.mp4');
    await realExec(ffmpeg.path, [
      '-v', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=15:d=0.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', inputVid,
    ]);
    const exp0 = await renderVfx(
      { project: dir, preset: 'filmic-grade', input: inputVid, exposure: '0', cache: true, fromFrame: '1', toFrame: '2', out: 'out/fg0.mp4' },
      deps,
    );
    expect(exp0.cached).toBe(false);
    expect(blenderCalls).toBe(5);

    const expHalf = await renderVfx(
      { project: dir, preset: 'filmic-grade', input: inputVid, exposure: '0.5', cache: true, fromFrame: '1', toFrame: '2', out: 'out/fg1.mp4' },
      deps,
    );
    expect(expHalf.cached).toBe(false);
    expect(blenderCalls).toBe(6);
    expect(capturedConfigs[5]?.exposure).toBe(0.5);

    // 7. Validation guards on new flags.
    await expect(renderVfx({ project: dir, preset: 'title-3d', tracking: '4.0', out: 'out/bad.mp4' }, deps)).rejects.toThrow(/--tracking/);
    await expect(renderVfx({ project: dir, preset: 'filmic-grade', input: inputVid, exposure: '5', out: 'out/bad.mp4' }, deps)).rejects.toThrow(/--exposure/);
    await expect(renderVfx({ project: dir, preset: 'title-3d', renderEngine: 'octane', out: 'out/bad.mp4' }, deps)).rejects.toThrow(/--render-engine/);
    await expect(
      renderVfx({ project: dir, preset: 'title-3d', engine: 'eevee', renderEngine: 'cycles', out: 'out/bad.mp4' }, deps),
    ).rejects.toThrow(/Conflicting --engine/);
  });

  it('compiles and executes BLENDER_VFX_DRIVER_SCRIPT verifying Fog Glow, tracking, metallic cards, device-stage rim lights, exposure, GPU auto-detect, and EEVEE fallback', async () => {
    const pyBin = await findPython3();
    if (!pyBin) return;

    const dir = await makeTempDir();
    const driverPath = path.join(dir, 'driver.py');
    await writeFile(driverPath, BLENDER_VFX_DRIVER_SCRIPT, 'utf8');

    // Syntax check via py_compile
    const compileCheck = await execa(pyBin, ['-m', 'py_compile', driverPath], { reject: false });
    expect(compileCheck.exitCode, compileCheck.stderr).toBe(0);

    // Source checks for key Phase 7 constructs
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('space_character');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('add_emissive_fog_glow_compositor');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('MetallicCardTop');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('MetallicCardSide');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('RimLeft');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('RimRight');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI")');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('view_settings.exposure');

    const mockPkgDir = path.join(dir, 'pymock');
    await mkdir(mockPkgDir, { recursive: true });
    await writeFile(path.join(mockPkgDir, 'bpy.py'), MOCK_BPY_P7, 'utf8');
    const dummyVideo = path.join(dir, 'in.mp4');
    await writeFile(dummyVideo, 'dummy', 'utf8');

    const runDriver = async (cfg: Record<string, unknown>, extraEnv: Record<string, string> = {}) => {
      const cfgPath = path.join(dir, `cfg-${Math.random().toString(36).slice(2)}.json`);
      const summaryPath = path.join(dir, `sum-${Math.random().toString(36).slice(2)}.json`);
      await writeFile(cfgPath, JSON.stringify(cfg), 'utf8');
      const r = await execa(pyBin, [driverPath, '--', '--bayaan-config', cfgPath], {
        env: { ...process.env, PYTHONPATH: mockPkgDir, MOCK_BPY_SUMMARY: summaryPath, ...extraEnv },
        reject: false,
      });
      return {
        exitCode: r.exitCode,
        stderr: r.stderr,
        summary: r.exitCode === 0 ? (JSON.parse(await readFile(summaryPath, 'utf8')) as Record<string, unknown>) : null,
      };
    };

    // 1. title-3d emissive transparent -> Fog Glow compositor + SetAlpha + tracking 1.35 + Cycles GPU OPTIX auto-detect!
    const emissive = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 'f1'),
        width: 1920,
        height: 1080,
        fps: 30,
        frameStart: 1,
        frameEnd: 3,
        transparent: true,
        engine: 'cycles',
        renderEngine: 'cycles',
        samples: 8,
        device: 'auto',
        look: 'agx',
        draft: true,
        text: 'MONOLITH',
        material: 'emissive',
        tracking: 1.35,
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_GPU_BACKEND: 'OPTIX' },
    );
    expect(emissive.exitCode, emissive.stderr).toBe(0);
    expect(emissive.summary?.engine).toBe('CYCLES');
    expect(emissive.summary?.cyclesDevice).toBe('GPU');
    expect(emissive.summary?.useCompositing).toBe(true);
    expect(emissive.summary?.filmTransparent).toBe(true);
    const curves = emissive.summary?.curves as Array<{ space_character: number }>;
    expect(curves[0]?.space_character).toBeCloseTo(1.35, 3);
    const emNodes = emissive.summary?.nodes as Array<{ id: string; type?: string; operation?: string; use_clamp?: boolean; arg1?: number }>;
    expect(emNodes.find((n) => n.id === 'CompositorNodeGlare')?.type).toBe('Fog Glow');
    expect(emNodes.find((n) => n.id === 'CompositorNodeSetAlpha')?.type).toBe('Replace Alpha');
    expect(emNodes.find((n) => n.id === 'ShaderNodeMath' && n.operation === 'SUBTRACT')).toMatchObject({
      operation: 'SUBTRACT',
      use_clamp: true,
      arg1: 0.05,
    });
    expect(emNodes.find((n) => n.id === 'ShaderNodeMath' && n.operation === 'DIVIDE')).toMatchObject({
      operation: 'DIVIDE',
      use_clamp: true,
      arg1: 0.95,
    });

    // 2. title-3d metallic -> studio reflection cards invisible to camera rays, CPU fallback resets compute_device_type='NONE'.
    const metallic = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 'f2'),
        width: 1920,
        height: 1080,
        fps: 30,
        frameStart: 1,
        frameEnd: 2,
        transparent: true,
        engine: 'cycles',
        renderEngine: 'cycles',
        samples: 8,
        device: 'auto',
        look: 'agx',
        text: 'GOLD',
        material: 'metallic',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_GPU_BACKEND: '' },
    );
    expect(metallic.exitCode, metallic.stderr).toBe(0);
    expect(metallic.summary?.cyclesDevice).toBe('CPU');
    expect(metallic.summary?.computeDeviceType).toBe('NONE');
    expect(metallic.summary?.probedBackends).toEqual(['OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI']);
    const mLights = metallic.summary?.lights as Array<{ name: string; visible_camera: boolean }>;
    expect(mLights.find((l) => l.name === 'MetallicCardTop')?.visible_camera).toBe(false);
    expect(mLights.find((l) => l.name === 'MetallicCardSide')?.visible_camera).toBe(false);

    // 3. device-stage hero/macro/wide -> studio rim kickers (RimLeft, RimRight, SoftboxTop) + distinct framing lenses.
    for (const [framing, expectedLens] of [['hero', 42], ['macro', 46], ['wide', 36]] as const) {
      const ds = await runDriver(
        {
          mode: 'preset',
          preset: 'device-stage',
          framesDir: path.join(dir, `ds-${framing}`),
          width: 1920,
          height: 1080,
          fps: 30,
          frameStart: 1,
          frameEnd: 2,
          transparent: false,
          engine: 'cycles',
          renderEngine: 'cycles',
          samples: 8,
          device: 'auto',
          look: 'agx',
          framing,
          lighting: 'studio',
        },
        { MOCK_BLENDER_VER: '5.0.1' },
      );
      expect(ds.exitCode, ds.stderr).toBe(0);
      const dsLights = (ds.summary?.lights as Array<{ name: string }>).map((l) => l.name);
      expect(dsLights).toEqual(expect.arrayContaining(['SoftboxTop', 'RimLeft', 'RimRight', 'FrontFill', 'BackGlow']));
      expect((ds.summary?.camera as { lens: number }).lens).toBe(expectedLens);
    }

    // 4. filmic-grade --exposure 0.45 sets scene.view_settings.exposure!
    const fg = await runDriver(
      {
        mode: 'preset',
        preset: 'filmic-grade',
        framesDir: path.join(dir, 'fg'),
        width: 640,
        height: 360,
        fps: 15,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'cycles',
        renderEngine: 'cycles',
        look: 'agx',
        inputPath: dummyVideo,
        exposure: 0.45,
        bloom: 0.35,
      },
      { MOCK_BLENDER_VER: '5.0.1' },
    );
    expect(fg.exitCode, fg.stderr).toBe(0);
    expect(fg.summary?.exposure).toBeCloseTo(0.45, 3);

    // 5. renderEngine='eevee' picks BLENDER_EEVEE on 5.0, BLENDER_EEVEE_NEXT on 4.3, and falls back to CYCLES on headless EGL error!
    const eevee5 = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 'e5'),
        width: 640,
        height: 360,
        fps: 15,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'eevee',
        renderEngine: 'eevee',
        look: 'agx',
      },
      { MOCK_BLENDER_VER: '5.0.1' },
    );
    expect(eevee5.exitCode, eevee5.stderr).toBe(0);
    expect(eevee5.summary?.engine).toBe('BLENDER_EEVEE');

    const eevee4 = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 'e4'),
        width: 640,
        height: 360,
        fps: 15,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'eevee',
        renderEngine: 'eevee',
        look: 'agx',
      },
      { MOCK_BLENDER_VER: '4.3.2' },
    );
    expect(eevee4.exitCode, eevee4.stderr).toBe(0);
    expect(eevee4.summary?.engine).toBe('BLENDER_EEVEE_NEXT');

    const eeveeFallback = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 'efb'),
        width: 640,
        height: 360,
        fps: 15,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'eevee',
        renderEngine: 'eevee',
        look: 'agx',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_FAIL_EEVEE_HEADLESS: '1' },
    );
    expect(eeveeFallback.exitCode, eeveeFallback.stderr).toBe(0);
    expect(eeveeFallback.summary?.renderAttempts).toEqual(['BLENDER_EEVEE', 'CYCLES']);
    expect(eeveeFallback.summary?.engine).toBe('CYCLES');
  });

  it('includes a clamped Fog Glow alpha floor remap [0.05, 1.0] -> [0.0, 1.0] in BLENDER_VFX_DRIVER_SCRIPT', () => {
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_floor.operation = "SUBTRACT"');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_floor.use_clamp = True');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_floor.inputs[1].default_value = 0.05');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_norm.operation = "DIVIDE"');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_norm.use_clamp = True');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('glow_norm.inputs[1].default_value = 0.95');
    expect(BLENDER_VFX_DRIVER_SCRIPT).toContain('nt.links.new(glow_norm.outputs["Value"], glow_alpha.inputs[0])');
  });
});
