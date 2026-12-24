import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from focus_check import FocusInputError, check_focus

def new_object(scene, name, data=None):
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj

def make_scene():
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 0.1
    camera = new_object(scene, "FollowCamera", bpy.data.cameras.new("FollowCamera"))
    camera.scale = (2, 3, 4)
    camera.data.dof.use_dof = True
    camera.data.dof.focus_distance = 50
    scene.camera = camera

    moving_surface = new_object(scene, "MovingSurface")
    mark = new_object(scene, "FocusMark")
    mark.location = (100, 100, 100)
    constraint = mark.constraints.new("COPY_LOCATION")
    constraint.target = moving_surface
    focus = new_object(scene, "MovingFocus")
    camera.data.dof.focus_object = focus

    directions = [(-1, 0, 0), (0, -1, 0), (1, 0, 0), (0, 1, 0), (-1, 0, 0)]
    for frame, direction in enumerate(directions, start=1):
        camera.location = (4 + frame, frame - 3, 6)
        forward = Vector(direction)
        side = Vector((-forward.y, forward.x, 0))
        camera.rotation_euler = forward.to_track_quat("-Z", "Y").to_euler()
        depth = 2 + frame / 4
        moving_surface.location = camera.location + forward * depth + side * (1 + frame / 3)
        offset = 0.1 if frame in (2, 3) else 0
        focus.location = camera.location + forward * (depth + offset) - side * 0.25
        camera.keyframe_insert(data_path="location", frame=frame)
        camera.keyframe_insert(data_path="rotation_euler", frame=frame)
        moving_surface.keyframe_insert(data_path="location", frame=frame)
        focus.keyframe_insert(data_path="location", frame=frame)

    scene.frame_set(5, subframe=0.25)
    return scene, camera, moving_surface, focus

def check(start=1, end=5, target="FocusMark"):
    return check_focus(bpy.context, target, start, end, 5)

def assert_issue(result, code, ranges):
    assert result["status"] == "unmeasurable", result
    assert [(issue["code"], issue["ranges"]) for issue in result["issues"]] == [(code, ranges)], result

def test_invalid_inputs():
    for start, end, tolerance, message in (
        (5, 1, 5, "起始帧不能大于结束帧"),
        (1.5, 5, 5, "整数"),
        (1, 5, math.nan, "有限的非负数"),
        (1, 5, math.inf, "有限的非负数"),
        (1, 5, -1, "有限的非负数"),
    ):
        try:
            check_focus(bpy.context, "FocusMark", start, end, tolerance)
        except FocusInputError as error:
            assert message in str(error), error
        else:
            raise AssertionError(f"非法参数通过检查 {(start, end, tolerance)}")

def test_focus_sources_and_camera_motion(scene, camera, focus):
    result = check()
    assert result["status"] == "fail", result
    assert result["measured_frames"] == 5, result
    assert result["over_tolerance_ranges"] == [[2, 3]], result
    assert result["max_error_frame"] in (2, 3), result
    assert math.isclose(result["max_error_mm"], 10, abs_tol=0.001), result
    assert scene.frame_current == 5 and scene.frame_subframe == 0.25

    camera.data.dof.focus_object = None
    for frame in range(1, 6):
        camera.data.dof.focus_distance = 2 + frame / 4
        camera.data.dof.keyframe_insert(data_path="focus_distance", frame=frame)
    result = check()
    assert result["status"] == "pass" and result["max_error_mm"] < 0.001, result
    camera.data.dof.focus_object = focus

def test_unmeasurable_frames(scene, camera):
    camera.data.dof.use_dof = False
    result = check()
    assert_issue(result, "dof_disabled", [[1, 5]])
    assert result["measured_frames"] == 0 and result["max_error_mm"] is None, result
    camera.data.dof.use_dof = True

    camera.data.type = "ORTHO"
    assert_issue(check(), "camera_type_unsupported", [[1, 5]])
    camera.data.type = "PERSP"

    assert_issue(check(target="MissingTarget"), "target_missing", [[1, 5]])
    behind = new_object(scene, "BehindCamera")
    behind.location = (7, -2, 6)
    assert_issue(check(end=1, target=behind.name), "target_behind_camera", [[1, 1]])

    alternate = new_object(scene, "Alternate", bpy.data.cameras.new("Alternate"))
    scene.timeline_markers.new("Follow", frame=1).camera = camera
    scene.timeline_markers.new("Alternate", frame=3).camera = alternate
    scene.frame_set(5, subframe=0.25)
    assert scene.camera == alternate
    scene.camera = camera
    result = check()
    assert_issue(result, "dof_disabled", [[3, 5]])
    assert result["measured_frames"] == 2 and result["over_tolerance_ranges"] == [[2, 2]], result
    assert scene.camera == camera and scene.frame_current == 5 and scene.frame_subframe == 0.25
    scene.timeline_markers.clear()

def test_bone_focus(scene, camera, moving_surface):
    scene.frame_set(1)
    armature_data = bpy.data.armatures.new("FocusRig")
    rig = new_object(scene, "FocusRig", armature_data)
    rig.location = moving_surface.location + Vector((1, 0, 0))
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bone = armature_data.edit_bones.new("LensAnchor")
    bone.head = (-1, 0, 0)
    bone.tail = (-1, 0, 1)
    bpy.ops.object.mode_set(mode="OBJECT")

    if hasattr(camera.data.dof, "focus_subtarget"):
        camera.data.dof.focus_object = rig
        camera.data.dof.focus_subtarget = "LensAnchor"
        result = check(end=1)
        assert result["status"] == "pass" and result["max_error_mm"] < 0.001, result
        camera.data.dof.focus_subtarget = "MissingBone"
        assert_issue(check(end=1), "focus_bone_missing", [[1, 1]])

if __name__ == "__main__":
    scene, camera, moving_surface, focus = make_scene()
    test_invalid_inputs()
    test_focus_sources_and_camera_motion(scene, camera, focus)
    test_unmeasurable_frames(scene, camera)
    test_bone_focus(scene, camera, moving_surface)
    print("focus_check_test: 通过", flush=True)
