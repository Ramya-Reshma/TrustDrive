# Plate masking: Phase 1 model shortlist

Status: waiting for approval. Option A (detection in Node with ONNX) is approved. Nothing has been downloaded and no code has been changed.

What the model must do: draw a box around a number plate (detection only, no OCR), export to ONNX, have a file under 50 MB, and carry a licence that allows commercial use as a hosted service.

## Candidates

| # | Model | Licence of the weights | Size (ONNX) | Trained on | Fit |
|---|---|---|---|---|---|
| 1 | **open-image-models** `yolo-v9-t-640-license-plate-end2end` (also s-608) | **MIT** (repo licence; weights published in the repo's own releases) | 7.4 MB (s-608: 27.2 MB) | General plate dataset, **not India-specific**; reported P 0.966 / R 0.896 / mAP50 0.958 on its own validation set | Ships ready for ONNX with NMS built in ("end2end"), so Node only needs pre-processing (resize/letterbox) and reading the boxes |
| 2 | **Babblu2821/alpr-plate-detector** (Hugging Face) | Card says **MIT**, but it was trained with **Ultralytics YOLO**. Ultralytics says every model trained with its code is **AGPL-3.0** whatever the card says; the datasets are CC BY 4.0 (attribution) | about 6 MB once exported | **Indian and European plates** (Roboflow Universe) | Best data fit, worst licence. The uploader's MIT tag does not override Ultralytics's position |
| 3 | **Train our own** with an Apache-2.0 detector (YOLOX or RT-DETR) on a licensed Indian dataset (for example Roboflow "Indian Licence Plate Detection", 696 images, CC BY 4.0) | **Apache-2.0** code, plus CC BY 4.0 attribution for the data | 5–40 MB | Indian plates (and our own photos later, kept out of git) | Cleanest licence and the best long-term accuracy, but it needs a training run (GPU hours) and labelled data. Python lives in `tools/plate-model/` only |

## What AGPL-3.0 means here (candidate 2, or any Ultralytics model)

- AGPL's network clause: if users interact with the software over a network, we must offer them the **complete source of the application** that uses it, under AGPL. Ultralytics reads this as covering the larger system (here, the whole TrustDrive API) and the trained weights. Ultralytics also says internal use can require its Enterprise licence.
- Removing that obligation needs a paid **Ultralytics Enterprise licence**.
- Not every lawyer agrees that weights are "derived" from the training code, and I found no court ruling. Treat this as a real risk, not a settled rule, and take legal advice before using an Ultralytics model in production.
- **Recommendation: no Ultralytics-trained weights in production** without that licence.

## Caveats for candidate 1

- The repository does not say which code trained the weights. The original YOLOv9 code (WongKinYiu) is **GPL-3.0**, not AGPL. GPL has no network clause, so running it as a service without shipping it is not "distribution". Even in the worst reading, a hosted service does not owe its source. This needs a one-line confirmation from you (or legal) that it is acceptable.
- The model was not trained on Indian plates. Indian plates differ: white, yellow, green and black backgrounds, two-row plates on some cars, and HSRP plates with the hologram. **Recall on Indian photos must be measured before we rely on it.** The plan below does that.

## Recommendation

1. **Start with candidate 1** (`yolo-v9-t-640`, 7.4 MB, MIT). The file is downloaded by a script and checked against a SHA-256 hash, never committed to git, and loaded behind the `PlateDetector` port.
2. **Measure it** on an Indian evaluation set (your sample photos, kept out of git, plus synthetic test images in git). Report precision and recall at the chosen confidence threshold. The design is fail-closed: a photo with no confident box goes to human review, never to public.
3. **If recall on Indian photos is too low**, move to candidate 3 (fine-tune an Apache-2.0 detector). Swapping models is just a new ONNX file behind the same port.
4. **Do not use candidate 2** unless TrustDrive buys an Ultralytics Enterprise licence.

## Sources

- open-image-models (MIT), model table and release assets: https://github.com/ankandrew/open-image-models
- Babblu2821/alpr-plate-detector: https://huggingface.co/Babblu2821/alpr-plate-detector
- Ultralytics licensing: https://www.ultralytics.com/license and https://www.ultralytics.com/blog/is-yolo-free-for-commercial-use
- Ultralytics staff on weights and AGPL: https://github.com/ultralytics/ultralytics/issues/2129
- Roboflow on AGPL risk: https://roboflow.com/blog/why-agpl-3-0-is-a-risk-for-computer-vision-teams
- Indian dataset (CC BY 4.0): https://universe.roboflow.com/ilpd/indian-licence-plate-detection
- Base detector licences (checked on GitHub): YOLOX Apache-2.0, RT-DETR Apache-2.0, YOLOv9 (WongKinYiu) GPL-3.0
