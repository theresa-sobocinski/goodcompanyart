import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

// Replaces only the original Oil Portrait; Character Portrait is unchanged.
export const MARTINI_DESIGN_ID = 'oil-0';
export const MARTINI_PROMPT_VERSION = 'lifestyle-martini-v1';
export const MARTINI_REFERENCE_VERSION = 'lifestyle-martini-reference-v1';
export const MARTINI_MASTER_PROMPT = `Create a sophisticated, quietly humorous impressionist oil painting of the pet in Image B sitting at a vintage cocktail bar, with its chin resting on a warm ivory tabletop and a martini glass delicately balanced on top of its head.

Closely match Image A's composition, artistic medium, brushwork, color palette, lighting, texture and atmosphere.

Image A defines the artistic direction and scene. Image B defines the pet's identity and recognizable physical characteristics.

Artistic direction
- Contemporary impressionist oil painting.
- Rich, expressive impasto brushwork.
- Visible, layered paint application and organic palette-knife marks.
- Thick, tactile-looking pigments.
- Loose, confident brushstrokes rather than meticulous detail.
- Soft, imperfect painted contours.
- Subtle variations in pigment density and color.
- Selectively realistic facial features.
- Warm, vintage-inspired atmosphere.
- Sophisticated independent-gallery aesthetic.
The artwork should resemble a collectible oil painting, not a digital illustration or a novelty pet portrait.

Composition
Closely preserve the composition of Image A.
- Position the pet centrally in the lower half of the artwork.
- Show the pet facing directly toward the viewer.
- The pet's chin rests naturally on the edge of a round ivory tabletop.
- Allow the ears to fall naturally according to the pet's anatomy.
- Keep the pet's face large, recognizable and emotionally expressive.
- Balance a single classic V-shaped martini glass directly on top of the pet's head.
- The base of the glass must visibly touch the top of the head.
- Include a clear, pale cocktail.`;

export function martiniTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Martini generation purpose.');
  return {
    design_id: MARTINI_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${MARTINI_PROMPT_VERSION}-final` : MARTINI_PROMPT_VERSION,
    reference_version: MARTINI_REFERENCE_VERSION, generation_prompt: MARTINI_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Martini in Lifestyle.',
    design_prompt: 'Image A defines the painted cocktail-bar scene; Image B defines the sole pet identity.',
    composition: 'Frontal pet centrally in lower half, chin on round ivory tabletop, one V-shaped martini balanced on head',
    palette: 'Natural pet coat colors, warm ivory tabletop and deep warm vintage bar colors from Image A',
    positioning: 'Large recognizable face; martini glass base visibly touching head; preserve reference scene and natural lower crop',
    background: 'Warm vintage cocktail-bar interior matching Image A, painted edge to edge',
    negative_constraints: 'No reference dog identity transfer, extra pets, extra glasses, floating glass, text, frame, mat, watermark, digital illustration or photorealism',
    normalization_background: '#FAF9F5', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}