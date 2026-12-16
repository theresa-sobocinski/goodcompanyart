import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

export const BELLY_DESIGN_ID = 'character-0';
export const BELLY_PROMPT_VERSION = 'character-belly-v1';
export const BELLY_REFERENCE_VERSION = 'character-belly-reference-v1';
export const BELLY_MASTER_PROMPT = `Create a playful, sophisticated painted portrait of the pet in Image B lying comfortably on its back with its belly exposed, closely matching the artistic direction and composition of Image A.

Image A defines the pose, composition, painting technique, brushwork, texture, perspective, and level of stylization.

Image B defines the pet's identity and recognizable physical characteristics.

Artistic direction
- Contemporary figurative illustration.
- Matte, gouache-inspired painting with subtle oil-paint characteristics.
- Rich, opaque pigments with visible organic brushstrokes.
- Simplified, rounded anatomical shapes.
- Selectively realistic facial features.
- Soft, imperfect painted edges.
- Restrained tonal shading.
- Subtle exaggeration that enhances the pet's personality.
- Authentic hand-painted appearance.
- Premium, contemporary gallery-art aesthetic.
The artwork should feel playful and affectionate without becoming cartoonish or overly realistic.

Composition and pose
Closely preserve the composition of Image A.
- Show the pet lying on its back, viewed from above at a slight angle.
- Arrange the body diagonally across the canvas.
- Position the head toward the upper left.
- Tilt the head gently toward the viewer.
- Both eyes must remain clearly visible.
- Allow the ears to fall naturally outward.
- Both front paws should be loosely curled toward the chest.
- Both hind legs should be raised and comfortably spread apart.
- The underside of the hind paws and paw pads should be visible.
- Create a softly rounded, relaxed belly.
- Allow the tail to curve naturally around the lower body.
- Maintain a compact, curved body silhouette rather than an elongated, stretched-out pose.
- Show the entire pet with comfortable margins around the ears, paws, and tail.
- Maintain generous negative space, particularly above the subject.
The pose should communicate a relaxed dog asking for belly rubs.

Do not depict the dog sitting upright, standing, or lying on its stomach.

Facial expression
- Happy, affectionate, relaxed, and naturally playful.
- Gentle head tilt.
- Warm, expressive eyes looking toward the viewer.
- A subtle, natural open-mouth smile.
- A small amount of visible tongue where appropriate.
- Avoid exaggerated grins, oversized eyes, or human-like expressions.

Color and background
- Uniform pure white background (#FFFFFF).
- Preserve the customer's pet's natural coat colors and markings.
- Use subtle, warm tonal variations within the painted subject.
- Render the belly naturally according to the pet's coat and anatomy.
- Preserve natural paw-pad pigmentation.
- No cream, beige, gray, or yellow background undertones.
- No background texture or artificial shadows.

Subject fidelity
Preserve the customer's pet's recognizable:
- Facial structure and muzzle.
- Breed-specific body proportions.
- Eye shape and color.
- Ear shape and placement.
- Natural coat color and texture.
- Distinctive markings.
- Paw shape and pigmentation.
- Tail length and shape.
Adapt the belly-up pose naturally to the customer's pet.

Do not transfer the reference Dalmatian's spots, coat colors, or physical characteristics to other pets.

Strict exclusions
- No photorealism.
- No glossy 3D rendering.
- No cartoon outlines.
- No vector illustration.
- No excessive individual fur detailing.
- No exaggerated obesity or unnatural body proportions.
- No additional or malformed limbs.
- No human-like hands or feet.
- No clothing or accessories.
- No furniture, bedding, or scenery.
- No text, pet name, frame, mat, signature, or watermark.
The finished artwork should feel like a charming, collectible contemporary art print from an independent design-led gallery.

Prioritize recognizable pet identity, a relaxed belly-up pose, emotional appeal, and consistent painterly execution across every generation.`;

export function bellyTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Belly generation purpose.');
  return {
    design_id: BELLY_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${BELLY_PROMPT_VERSION}-final` : BELLY_PROMPT_VERSION,
    reference_version: BELLY_REFERENCE_VERSION, generation_prompt: BELLY_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Belly.',
    design_prompt: 'Image A defines fixed belly-up pose and painting style; Image B is the sole pet identity reference.',
    composition: 'Compact diagonal belly-up full body, head upper left, both eyes visible, curled front paws, raised hind paws with pads visible',
    palette: 'Natural coat colors and paw-pad pigmentation on uniform pure white #FFFFFF',
    positioning: 'Viewed from above at a slight angle; relaxed rounded belly and curved tail, comfortable margins around entire pet',
    background: '#FFFFFF', negative_constraints: 'See generation_prompt strict exclusions',
    normalization_background: '#FFFFFF', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}