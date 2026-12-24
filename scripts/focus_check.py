import argparse
import json
import math
import sys

import bpy

MIN_FOCUS_DISTANCE_BU = 0.00001
SUPPORTED_ENGINES = {"BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"}

class FocusInputError(ValueError):
    pass

class UnmeasurableFrame(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code

def evaluated_object(obj, depsgraph):
    evaluated = obj.evaluated_get(depsgraph)
    if not evaluated.is_evaluated:
        raise UnmeasurableFrame("object_not_evaluated", f"依赖图中没有求值后的物体 {obj.name}")
    return evaluated

def focus_depth(dof, depsgraph, axis, camera_position):
    if dof.focus_object is None:
        return max(dof.focus_distance, MIN_FOCUS_DISTANCE_BU)

    focus_object = evaluated_object(dof.focus_object, depsgraph)
    focus_transform = focus_object.matrix_world
    bone_name = getattr(dof, "focus_subtarget", "")
    if bone_name:
        bone = focus_object.pose.bones.get(bone_name) if focus_object.pose else None
        if bone is None:
            raise UnmeasurableFrame("focus_bone_missing", f"找不到焦点骨骼 {bone_name}")
        focus_transform = focus_transform @ bone.matrix

    distance = abs((focus_transform.translation - camera_position).dot(axis))
    return max(distance, MIN_FOCUS_DISTANCE_BU)

def measure_frame(scene, target, depsgraph, unit_scale):
    if bpy.app.autoexec_fail:
        raise UnmeasurableFrame("autoexec_blocked", "Blender 阻止了工程中的脚本或驱动")
    if scene.camera is None:
        raise UnmeasurableFrame("camera_missing", "场景没有有效相机")
    camera = evaluated_object(scene.camera, depsgraph)
    if camera.type != "CAMERA" or camera.data.type != "PERSP":
        raise UnmeasurableFrame("camera_type_unsupported", "只测量透视相机")
    if not camera.data.dof.use_dof:
        raise UnmeasurableFrame("dof_disabled", "有效相机没有开启景深")

    matrix = camera.matrix_world
    camera_position = matrix.translation
    axis = -matrix.col[2].to_3d().normalized()
    if not all(math.isfinite(value) for value in axis) or axis.length_squared == 0:
        raise UnmeasurableFrame("camera_axis_invalid", "相机光轴无效")

    target_position = evaluated_object(target, depsgraph).matrix_world.translation
    target_depth = (target_position - camera_position).dot(axis)
    if not math.isfinite(target_depth):
        raise UnmeasurableFrame("target_depth_invalid", "目标的光轴距离无效")
    if target_depth <= 0:
        raise UnmeasurableFrame("target_behind_camera", "目标位于相机平面上或相机后方")

    focal_depth = focus_depth(camera.data.dof, depsgraph, axis, camera_position)
    error_mm = abs(target_depth - focal_depth) * unit_scale * 1000
    if not math.isfinite(error_mm):
        raise UnmeasurableFrame("focus_error_invalid", "焦平面偏差无效")
    return error_mm

def append_frame(ranges, frame):
    if ranges and frame == ranges[-1][1] + 1:
        ranges[-1][1] = frame
    else:
        ranges.append([frame, frame])

def check_focus(context, target_name, start, end, tolerance_mm):
    frame_parameter = bpy.types.Scene.bl_rna.functions["frame_set"].parameters["frame"]
    minimum, maximum = frame_parameter.hard_min, frame_parameter.hard_max
    if type(start) is not int or type(end) is not int or not minimum <= start <= end <= maximum:
        raise FocusInputError(f"帧号必须是 {minimum} 至 {maximum} 之间的整数，且起始帧不能大于结束帧")
    if not isinstance(tolerance_mm, (int, float)) or not 0 <= tolerance_mm < math.inf:
        raise FocusInputError("--tolerance-mm 必须是有限的非负数")

    scene = context.scene
    target = scene.objects.get(target_name)
    unit_scale = scene.unit_settings.scale_length
    result = {
        "status": "unmeasurable",
        "scene": scene.name,
        "view_layer": context.view_layer.name,
        "target": target_name,
        "start": start,
        "end": end,
        "tolerance_mm": tolerance_mm,
        "unit_scale_m_per_bu": unit_scale,
        "measured_frames": 0,
        "max_error_mm": None,
        "max_error_frame": None,
        "over_tolerance_ranges": [],
        "issues": [],
    }
    if target is None:
        result["issues"].append({
            "code": "target_missing",
            "message": "场景中没有指定目标",
            "ranges": [[start, end]],
        })
        return result
    if scene.render.engine not in SUPPORTED_ENGINES:
        result["issues"].append({
            "code": "engine_unsupported",
            "message": "只测量 Eevee 或 Cycles 景深",
            "ranges": [[start, end]],
        })
        return result

    initial_frame, initial_subframe = scene.frame_current, scene.frame_subframe
    initial_camera = scene.camera
    issues = {}
    try:
        for frame in range(start, end + 1):
            scene.frame_set(frame)
            depsgraph = context.evaluated_depsgraph_get()
            try:
                error_mm = measure_frame(scene, target, depsgraph, unit_scale)
            except UnmeasurableFrame as error:
                key = (error.code, str(error))
                append_frame(issues.setdefault(key, []), frame)
                continue
            result["measured_frames"] += 1
            if result["max_error_mm"] is None or error_mm > result["max_error_mm"]:
                result["max_error_mm"] = error_mm
                result["max_error_frame"] = frame
            if error_mm > tolerance_mm:
                append_frame(result["over_tolerance_ranges"], frame)
    finally:
        scene.frame_set(initial_frame, subframe=initial_subframe)
        if scene.camera != initial_camera:
            scene.camera = initial_camera

    result["issues"] = [
        {"code": code, "message": message, "ranges": ranges}
        for (code, message), ranges in issues.items()
    ]
    if not issues:
        result["status"] = "fail" if result["over_tolerance_ranges"] else "pass"
    return result

def main():
    parser = argparse.ArgumentParser(description="逐帧测量焦平面与目标表面的偏差")
    parser.add_argument("--target", required=True, help="贴在跟焦位置的物体名，使用其求值后的世界原点")
    parser.add_argument("--start", type=int, required=True, help="起始 Blender 帧号，含此帧")
    parser.add_argument("--end", type=int, required=True, help="结束 Blender 帧号，含此帧")
    parser.add_argument("--tolerance-mm", type=float, required=True, help="允许的最大光轴偏差，单位为毫米")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    try:
        result = check_focus(bpy.context, args.target, args.start, args.end, args.tolerance_mm)
    except FocusInputError as error:
        parser.error(str(error))

    print(json.dumps(result, ensure_ascii=False, allow_nan=False), flush=True)
    return 0 if result["status"] == "pass" else 1

if __name__ == "__main__":
    sys.exit(main())
