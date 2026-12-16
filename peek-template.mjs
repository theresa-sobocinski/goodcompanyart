import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

// Replaces The Lounger without changing product/cart/set identifiers.
export const PEEK_DESIGN_ID = 'character-1';
export const PEEK_PROMPT_VERSION = 'editorial-peek-v1';
export const PEEK_REFERENCE_VERSION = 'editorial-peek-reference-v1';
export const PEEK_MASTER_PROMPT = `Create an original, contemporary editorial painting featuring the pet in Image B, using Image A as a reference for color treatment, artistic medium, visual simplicity, and overall aesthetic.

The artwork should capture an intimate, playful, everyday moment through bold color blocking, unexpected cropping, and expressive composition.

Artistic direction
- Vintage European pop-art-inspired aesthetic.
- Smooth, matte acrylic-style painting.
- Large, uninterrupted blocks of saturated color.
- Subtle, fine-grain painted texture.
- Clean, organic silhouettes.
- Simplified shapes with selectively realistic facial features.
- Expressive, glossy eyes with natural highlights.
- Restrained shading and minimal brushstroke visibility.
- Strong contrast between the pet and surrounding colors.
- Sophisticated, playful, contemporary editorial composition.

Composition
- Depict the pet curiously peeking around or over a sculptural piece of colorful furniture.
- Use an asymmetrical, off-center composition.
- Feature a close-up of the pet's face, with one or both ears and optionally a visible front paw.
- Allow large geometric or organic color shapes to occupy approximately 50–65% of the artwork.
- Preserve generous negative space.
- Use unexpected, cinematic cropping.
- Keep the environment minimal and abstracted.
- Create an independently composed scene rather than reproducing an existing painting's arrangement, pose, or crop.

Color palette
Use bold, pigment-rich colors with a sophisticated vintage sensibility.
Primary palette:
- Kelly green: #009D48
- Chalk white: #F4F3F0
- Ink black: #14191F
- Golden ochre: #C78D25
- Soft peach: #F0B69B
Alternative accent colors:
- French blue: #34579B
- Tomato red: #C83D32
- Golden mustard: #C99A29
- Butter yellow: #E5CE86
Limit each artwork to approximately three or four dominant colors, excluding natural variations in the pet's coat.
Colors should be rich, clean, and confident rather than dusty, overly muted, rustic, or fluorescent.

Subject fidelity
Preserve the customer's pet's recognizable facial structure, breed, eye shape, ear shape, muzzle, coat color, markings, and distinctive features.
The pet should look curious, affectionate, relaxed, and naturally expressive.
Do not transfer the reference pet's physical characteristics to the customer's pet.

Strict exclusions
- No heavy oil-paint texture.
- No visible impasto.
- No rustic or farmhouse aesthetic.
- No muted olive or muddy brown color treatment.
- No excessive fur detail.
- No cartoon outlines.
- No vector illustration aesthetic.
- No photorealism.
- No complex background scenery.
- No artificial gradients.
- No generic centered pet portrait.
- No reproduction of an existing artist's composition.
- No frame, mat, text, signature, or watermark.

The finished artwork should feel like a collectible contemporary art print from an independent design-led gallery. It should appeal to customers who appreciate fashion, modern interiors, vintage color palettes, and understated playful design.

Prioritize artistic composition and emotional appeal while preserving the recognizable identity of the customer's pet.`;

export function peekTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Peek generation purpose.');
  return {
    design_id: PEEK_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${PEEK_PROMPT_VERSION}-final` : PEEK_PROMPT_VERSION,
    reference_version: PEEK_REFERENCE_VERSION, generation_prompt: PEEK_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Peek.',
    design_prompt: 'Image A is editorial style only; Image B is the sole pet identity reference.',
    composition: 'Asymmetrical close-up peeking around sculptural furniture; independently composed cinematic crop',
    palette: 'Three or four bold pigment-rich vintage colors from generation_prompt',
    positioning: 'Off-center face with ears and optional front paw; preserve identity without copying reference pose',
    background: '#C78D25', negative_constraints: 'See generation_prompt strict exclusions',
    normalization_background: '#C78D25', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}