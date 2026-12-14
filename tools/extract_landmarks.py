"""
批量导出人脸关键点（可选工具，用于校准脸型分类阈值）。

用途：
    1. 收集一批已标注脸型的照片，按类别分文件夹存放，例如：
         samples/round/001.jpg
         samples/oval/002.jpg
    2. 运行本脚本导出每张照片的关键点 JSON
    3. 用 node 读取这些 JSON，统计各脸型的指标分布，回头调整
       shared/faceShape.js 里的 PROFILES / IDEAL 区间

依赖：
    pip install mediapipe

用法：
    python tools/extract_landmarks.py <图片目录> <输出目录>

注意：图片路径含中文时，个别版本的 mediapipe 可能读取失败，
      建议把样本放到纯英文路径下。
"""
import json
import sys
from pathlib import Path

import mediapipe as mp
from mediapipe.tasks import python as mpp
from mediapipe.tasks.python import vision

MODEL = Path(__file__).resolve().parent.parent / "public" / "models" / "face_landmarker.task"
EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)

    src = Path(sys.argv[1])
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)

    options = vision.FaceLandmarkerOptions(
        base_options=mpp.BaseOptions(model_asset_path=str(MODEL)),
        num_faces=1,
    )
    detector = vision.FaceLandmarker.create_from_options(options)

    total, ok = 0, 0
    for path in src.rglob("*"):
        if path.suffix.lower() not in EXTS:
            continue
        total += 1
        label = path.parent.name  # 用上级文件夹名作为脸型标签
        try:
            image = mp.Image.create_from_file(str(path))
            result = detector.detect(image)
            if not result.face_landmarks:
                print(f"[跳过] 未检测到人脸：{path}")
                continue
            landmarks = [{"x": p.x, "y": p.y, "z": p.z} for p in result.face_landmarks[0]]
            record = {
                "file": str(path),
                "label": label,
                "width": image.width,
                "height": image.height,
                "landmarks": landmarks,
            }
            target = out / f"{label}_{path.stem}.json"
            target.write_text(json.dumps(record), encoding="utf-8")
            ok += 1
        except Exception as e:  # noqa: BLE001
            print(f"[失败] {path}: {e}")

    print(f"完成：{ok}/{total} 张成功，输出目录 {out}")


if __name__ == "__main__":
    main()
