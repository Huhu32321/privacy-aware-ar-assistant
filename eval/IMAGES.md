# Eval images

12 photos from the [COCO 2017](https://cocodataset.org) validation set (Lin et al., 2014), chosen by `scripts/coco-select.mjs`:
licence allows redistribution and modification (CC BY, CC BY-SA, no known restrictions or US Gov work), indoor, 1–3 people, at least one face large enough for the on-device face model, and no children. Several include a TV, laptop or phone screen.

Only the **filtered** versions (`images/bystanders`, `images/strict`) are in this repository. The unfiltered originals are not; they can be fetched from COCO by id.
Exception: the three sample scenes of the online demo (`public/samples/`: coco-9483, coco-177015, coco-345356, all CC BY 2.0) are included unfiltered, resized to 640 px, because the page filters them in the browser. Their answers in `public/samples/samples.json` are the model's recorded replies from the eval run (`tools/build-samples.py`).
Original photographers are credited through the Flickr page of each photo. Changes made: faces pixelated and/or screens covered, resized to 640 px. Filtered versions of CC BY-SA photos are released under the same CC BY-SA 2.0 licence.

| File | COCO id | Licence | Source (Flickr) |
|---|---|---|---|
| coco-9483.jpg | 9483 | [Attribution License](http://creativecommons.org/licenses/by/2.0/) | http://farm4.staticflickr.com/3179/2986591710_d76622fdf0_z.jpg |
| coco-25394.jpg | 25394 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm1.staticflickr.com/38/87248274_fe9dc3879b_z.jpg |
| coco-50811.jpg | 50811 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm9.staticflickr.com/8328/8133371246_ae679ac932_z.jpg |
| coco-147415.jpg | 147415 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm4.staticflickr.com/3660/3306226020_d7f6dcd2f9_z.jpg |
| coco-177015.jpg | 177015 | [Attribution License](http://creativecommons.org/licenses/by/2.0/) | http://farm1.staticflickr.com/131/355302776_1d1215b7c1_z.jpg |
| coco-297084.jpg | 297084 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm6.staticflickr.com/5510/10199431365_8ae1b637f4_z.jpg |
| coco-345356.jpg | 345356 | [Attribution License](http://creativecommons.org/licenses/by/2.0/) | http://farm1.staticflickr.com/58/195983274_6fb2676229_z.jpg |
| coco-346968.jpg | 346968 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm8.staticflickr.com/7309/9970559874_9a86b357a1_z.jpg |
| coco-356424.jpg | 356424 | [Attribution License](http://creativecommons.org/licenses/by/2.0/) | http://farm9.staticflickr.com/8116/8607070980_b791deaeb4_z.jpg |
| coco-402720.jpg | 402720 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm8.staticflickr.com/7245/7276665146_20af39bbaf_z.jpg |
| coco-491366.jpg | 491366 | [Attribution-ShareAlike License](http://creativecommons.org/licenses/by-sa/2.0/) | http://farm4.staticflickr.com/3031/2548567657_4f81a39e0f_z.jpg |
| coco-537991.jpg | 537991 | [Attribution License](http://creativecommons.org/licenses/by/2.0/) | http://farm1.staticflickr.com/136/317343650_bcd1ba28ef_z.jpg |
