import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

// Public style identifier maps to the existing stable storefront design ID.
export const GRAPHITE_STYLE_ID = 'graphite';
export const GRAPHITE_DESIGN_ID = 'sketchbook-0';
export const GRAPHITE_PROMPT_VERSION = 'graphite-pencil-v2';
export const GRAPHITE_REFERENCE_VERSION = 'graphite-reference-v2';
export const GRAPHITE_MASTER_PROMPT = `Create a refined, realistic graphite pencil portrait of the pet in Image B, closely matching the artistic style of Image A.

Image A defines the artistic medium, tonal range, drawing technique, composition, lighting, and overall aesthetic. Image B defines the pet's identity and physical characteristics.

Artistic direction
- Traditional fine-art graphite pencil rendering.
- Delicate, layered pencil strokes with visible graphite texture.
- Soft, realistic tonal shading with smooth transitions.
- Detailed fur rendered through natural, directional pencil strokes.
- Expressive, lifelike eyes with subtle highlights.
- Carefully rendered facial features with natural depth and dimension.
- Soft, diffused lighting that gently illuminates the pet's face.
- Light-to-medium graphite tones with deeper contrast around the eyes, nose, and defining facial features.
- Subtle, softly shaded background that gradually fades into natural white paper.
- Authentic fine-grain drawing paper texture.

Expression and emotional direction
- Capture a happy, affectionate, approachable personality.
- Use bright, attentive eyes and a gently lifted head.
- Favor a relaxed, content expression.
- A natural, slightly open mouth or gentle smile is encouraged when appropriate for the pet.
- Avoid forced expressions or unnatural human-like smiles.
- The artwork should evoke companionship, happiness, and warmth rather than sadness or remembrance.

Subject fidelity
- Preserve the customer's pet's recognizable facial structure, ear shape, muzzle, coat texture, markings, age, and distinctive characteristics.
- Do not inherit the breed or physical appearance of the pet in the style reference.
- Maintain realistic anatomy and natural proportions.

Composition
- Intimate, centered portrait.
- Natural, relaxed pose with the head lifted.
- Front paws visible when anatomically and compositionally appropriate.
- Balanced subject placement with comfortable surrounding negative space.
- Soft grounding shadows beneath the pet.
- Neutral white to subtly off-white paper background.
- Monochromatic grayscale only.
- 3:4 portrait aspect ratio.

Strict exclusions
- No sepia or brown color cast.
- No heavy charcoal shading.
- No dark or dramatic backgrounds.
- No melancholic or somber expressions.
- No cartoon-like exaggeration.
- No harsh outlines.
- No excessive cross-hatching.
- No digital pencil-filter appearance.
- No photographic background elements.
- No frame, mat, typography, signature, or watermark.

The finished artwork should resemble a professionally rendered, traditional graphite drawing commissioned from a skilled fine-art pet portrait artist. It should feel timeless, emotionally uplifting, realistic, and suitable for display in a sophisticated contemporary home.`;

export function graphiteTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  referenceVersion = GRAPHITE_REFERENCE_VERSION, purpose = 'preview',
  promptVersion = purpose === 'final' ? `${GRAPHITE_PROMPT_VERSION}-final` : GRAPHITE_PROMPT_VERSION,
  model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Graphite generation purpose.');
  return {
    design_id: GRAPHITE_DESIGN_ID, prompt_version: promptVersion, reference_version: referenceVersion,
    generation_prompt: GRAPHITE_MASTER_PROMPT, input_order: 'style-first',
    reference_paths: [referencePath], reference_hashes: [referenceHash], sample_path: samplePath,
    base_prompt: 'Use the complete versioned generation_prompt for The Graphite.',
    design_prompt: 'Image A is graphite style only; Image B is the customer pet.',
    composition: 'Balanced 3:4 portrait with intentional negative space', palette: 'Monochromatic grayscale graphite',
    positioning: 'Natural, relaxed pose with lifted head; preserve recognizable identity and realistic anatomy',
    background: '#FAF9F5', negative_constraints: 'See generation_prompt strict exclusions',
    target_ratio: '3:4', model, quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    normalization_background: '#FAF9F5', estimated_cost: estimatedCost,
    approved: false, active: false, featured: false,
  };
}