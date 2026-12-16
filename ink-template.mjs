import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

export const INK_DESIGN_ID = 'sketchbook-0';
export const INK_PROMPT_VERSION = 'ink-wash-v1';
export const INK_REFERENCE_VERSION = 'ink-wash-reference-v1';
export const INK_MASTER_PROMPT = `Create a sophisticated, expressive black ink wash portrait of the pet in Image B, closely matching the artistic direction of Image A.

Image A defines the artistic medium, brushwork, tonal contrast, composition, color palette, and level of abstraction. Image B defines the pet's identity and recognizable physical characteristics.

Artistic direction
- Traditional black India ink and diluted ink wash technique.
- Bold, fluid, spontaneous brushstrokes.
- Deep, concentrated black ink contrasted with translucent cool-gray washes.
- Organic variations in brush pressure, ink saturation, and stroke thickness.
- Expressive, irregular, and intentionally unfinished contours.
- Selective realism around the eyes, nose, and mouth.
- Broad, confident brushstrokes throughout the remaining portrait.
- Use untouched white paper to define highlights and lighter areas of the pet's coat.
- Subtle natural ink bleeding and feathering.
- Minimal fine-line detailing.
- Authentic, hand-painted fine-art appearance.
The artwork should feel spontaneous and artistically confident rather than meticulously rendered.

Composition
- Head-and-neck portrait only.
- Natural three-quarter-facing pose.
- Turn the pet's head approximately 25–35 degrees toward the left.
- Both eyes should remain visible.
- Slightly lifted chin with an attentive, relaxed expression.
- Position the pet subtly right of center.
- Maintain generous negative space above and around the subject.
- Allow the lower neck to dissolve naturally into incomplete, expressive brushstrokes.
- No defined shoulders, paws, or full-body rendering.
- 3:4 portrait aspect ratio.

Fixed color palette
- Neutral white paper: #F7F7F7
- Deep black ink: #101014
- Dark cool gray: #53545A
- Diluted cool gray: #A4A5A8
Maintain a high-contrast, neutral-to-cool monochromatic palette.

The background must appear clean white, not cream, ivory, beige, or yellow. Paper texture should be extremely subtle.

Subject fidelity
Preserve the customer's pet's recognizable facial structure, eye shape, ear shape, muzzle, breed-specific proportions, coat patterns, and distinctive markings.

Translate natural coat colors into appropriate black ink densities and gray washes.

For dark-coated pets, use strategic white negative space to preserve facial definition. For light-coated pets, use fewer, more selective ink marks.

Do not transfer the reference dog's breed, markings, or physical characteristics to the customer's pet.

Strict exclusions
- No warm or sepia undertones.
- No beige or cream backgrounds.
- No charcoal or crayon texture.
- No conventional pencil shading.
- No detailed individual fur strands.
- No excessive cross-hatching.
- No decorative ink splatters.
- No heavy, muddy gray shading.
- No photorealism.
- No smooth digital illustration.
- No cartoon-like features.
- No scenery or background objects.
- No frame, mat, typography, signature, or watermark.
The finished artwork should resemble an original ink painting from a contemporary independent artist. It should feel refined, understated, expressive, and suitable for a premium contemporary art gallery.

Prioritize artistic restraint, confident brushwork, emotional expression, and recognizable pet identity.`;

export function inkTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Ink generation purpose.');
  return {
    design_id: INK_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${INK_PROMPT_VERSION}-final` : INK_PROMPT_VERSION,
    reference_version: INK_REFERENCE_VERSION,
    generation_prompt: INK_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash], sample_path: samplePath,
    base_prompt: 'Use the complete versioned generation_prompt for The Ink.',
    design_prompt: 'Image A is ink-wash style only; Image B is the customer pet.',
    composition: 'Head-and-neck three-quarter portrait, right of center, dissolving into 3:4 white space',
    palette: 'Neutral white #F7F7F7, black #101014, cool grays #53545A and #A4A5A8',
    positioning: 'Pet subtly right of center; expressive unfinished neck; preserve identity',
    background: '#F7F7F7', negative_constraints: 'See generation_prompt strict exclusions',
    target_ratio: '3:4', model, quality: purpose === 'final' ? 'high' : 'medium',
    size: '1024x1536', output_format: 'png', normalization_background: '#F7F7F7', estimated_cost: estimatedCost,
    approved: false, active: false, featured: false,
  };
}
