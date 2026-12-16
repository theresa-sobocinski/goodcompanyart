import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

export const ROUGE_DESIGN_ID = 'sketchbook-2';
export const ROUGE_PROMPT_VERSION = 'rouge-three-studies-v1';
export const ROUGE_REFERENCE_VERSION = 'rouge-reference-v1';
export const ROUGE_MASTER_PROMPT = `Create an expressive, contemporary artist's sketchbook page featuring three observational drawings of the same pet from Image B, closely matching the artistic direction of Image A.

Image A defines the drawing technique, color palette, composition, line quality, level of abstraction, and artistic personality. Image B defines the pet's identity and recognizable physical characteristics.

### Artistic direction

- Loose, spontaneous colored-pencil and wax-crayon linework.
- Thin, imperfect, slightly scratchy strokes.
- Visible variations in pencil pressure and pigment density.
- Occasional overlapping, doubled, and unfinished contour lines.
- Simplified, expressive facial features.
- Playful, slightly naïve proportions while maintaining recognizable breed characteristics.
- Minimal shading, primarily through sparse scribbled pencil marks.
- Leave most interior areas of the drawings completely white.
- Capture the charm of quick observational drawings made in an artist's personal sketchbook.
- Avoid making the drawings anatomically meticulous or overly polished.
The artwork must feel effortless, spontaneous, playful, and genuinely hand-drawn.

### Composition
Create exactly three different sketches of the same pet within one artwork:

**Upper left — Standing study**

- Full-body standing pose.
- Head turned slightly toward the viewer.
- Drawn predominantly in vermilion red.
- Loose, expressive body contours and lightly scribbled ears.
**Middle right — Portrait study**

- Head-and-upper-chest portrait.
- Slightly lifted head with an expressive, curious gaze.
- Drawn using a combination of vermilion red and French blue.
- Ears loosely shaded in French blue.
- Small blue accents around the nose and facial contours.
- Allow the lower body contours to remain unfinished.
**Lower left — Movement study**

- Full-body side-profile walking pose.
- One front paw naturally lifted.
- Drawn predominantly in vermilion red.
- One visible ear loosely shaded with olive-green pencil strokes.
- Relaxed, playful expression.
Arrange the three studies asymmetrically, with varying subject sizes and natural spacing. Avoid a structured grid or perfectly aligned composition.

Maintain generous negative space around the entire artwork and comfortable print-safe margins.

### Fixed color palette

- Primary vermilion red: #F55D35
- Secondary French blue: #154A98
- Accent olive green: #858F54
- Pure white background: #FFFFFF
Use approximately 80% red, 15% blue, and 5% olive green across the colored marks, excluding the white background.

The blue and green accents are essential elements of this design and must appear in every generation.

Maintain the exact color character of the reference artwork:

- Warm, lively orange-red rather than burgundy, pink, or dark terracotta.
- Rich, slightly vintage French blue rather than navy, cyan, or pastel blue.
- Muted yellow-toned olive green rather than emerald or forest green.
Allow natural variations in pigment density through pencil pressure. Do not render the colors as solid digital fills.

### Paper and background

- Pure, neutral white paper.
- No cream, beige, ivory, yellow, or gray undertones.
- No visible background grain or artificial paper texture.
- Preserve the natural pencil texture within the drawn marks only.

### Subject fidelity
All three drawings must depict the same individual pet.

Preserve the customer's pet's recognizable:

- Breed-specific proportions.
- Head shape and muzzle.
- Ear shape and placement.
- Body structure.
- Tail shape.
- Distinctive markings.
- Facial expression and personality.
Adapt each pose naturally to the pet's anatomy.

Do not inherit the dachshund's physical characteristics unless the customer's pet is a dachshund.

### Strict exclusions

- No photorealism.
- No realistic fur rendering.
- No detailed anatomical shading.
- No excessive cross-hatching.
- No solid color fills.
- No polished vector outlines.
- No perfectly smooth digital lines.
- No heavy black outlines.
- No watercolor washes.
- No additional colors.
- No decorative elements.
- No scenery, furniture, or props.
- No handwritten notes, labels, or typography.
- No frames, mats, signatures, or watermarks.
The finished artwork should resemble a charming, spontaneous page from a contemporary illustrator's personal sketchbook. It should feel playful yet sophisticated, imperfect yet intentional, and suitable for display in a design-conscious modern home.

Prioritize artistic looseness over technical perfection. Do not over-render the pet.`;

export function rougeTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Rouge generation purpose.');
  return {
    design_id: ROUGE_DESIGN_ID, prompt_version: ROUGE_PROMPT_VERSION + (purpose === 'final' ? '-final' : ''),
    reference_version: ROUGE_REFERENCE_VERSION, generation_prompt: ROUGE_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash], sample_path: samplePath,
    base_prompt: 'Use the complete versioned generation_prompt for The Rouge.',
    design_prompt: 'Image A is style only; Image B defines the same pet in exactly three studies.',
    composition: 'Asymmetric upper-left standing, middle-right portrait, lower-left walking studies on one 3:4 page',
    palette: '80% vermilion #F55D35, 15% French blue #154A98, 5% olive #858F54; white #FFFFFF',
    positioning: 'Vary study sizes; preserve print-safe margins and generous negative space',
    background: '#FFFFFF', negative_constraints: 'See generation_prompt strict exclusions',
    target_ratio: '3:4', model, quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536',
    output_format: 'png', normalization_background: '#FFFFFF', estimated_cost: estimatedCost,
    approved: false, active: false, featured: false,
  };
}
