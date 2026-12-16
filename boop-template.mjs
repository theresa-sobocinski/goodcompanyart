import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

// Replaces Peek without changing saved artwork, cart, or order identifiers.
export const BOOP_DESIGN_ID = 'character-1';
export const BOOP_PROMPT_VERSION = 'character-boop-v1';
export const BOOP_REFERENCE_VERSION = 'character-boop-reference-v1';
export const BOOP_MASTER_PROMPT = `Create a playful, contemporary fine-art painting of the pet in Image B, captured from an exaggerated close-up perspective with its nose approaching the viewer, as though the pet is curiously sniffing the camera.

Use Image A as the visual reference for artistic medium, perspective, composition, brushwork, texture, and level of realism. Use Image B exclusively for the pet's identity and physical characteristics.

Artistic direction
- Contemporary figurative illustration.
- Matte, gouache-inspired painting with subtle oil-paint qualities.
- Rich, opaque pigments with visible, organic brushwork.
- Simplified anatomical shapes with selectively realistic facial features.
- Softly imperfect painted edges.
- Restrained tonal shading.
- Playful perspective without cartoonish anatomy.
- Sophisticated, contemporary gallery-art aesthetic.
- Authentic hand-painted appearance rather than digital rendering.

Composition and perspective
- Extreme close-up of the pet's face from a slightly low, nose-level perspective.
- The nose should be prominently enlarged through natural wide-angle perspective, occupying approximately 45–60% of the canvas width.
- Position the nose in the lower center of the composition.
- Both eyes must remain clearly visible above the nose.
- The pet should appear to be approaching and sniffing the viewer.
- Allow the ears to naturally frame the sides of the face.
- Crop the lower muzzle and body naturally at the bottom edge.
- Maintain approximately 20–25% negative space above the head.
- Preserve a slightly imperfect, organic composition rather than enforcing perfect symmetry.
- Do not show the full body.
The exaggerated nose is the defining feature of this design. The perspective should feel affectionate, humorous, and immediately recognizable.

Facial expression
- Curious, endearing, and quietly playful.
- Natural, expressive eyes with restrained highlights.
- Relaxed facial muscles.
- Direct or nearly direct eye contact with the viewer.
- Avoid exaggerated cartoon eyes or forced human-like smiles.

Color and background
- Preserve the customer's pet's natural coat colors and markings.
- Use rich, matte, pigment-like colors.
- Maintain the subtle tonal warmth of traditional painted artwork.
- Use a uniform pure white background (#FFFFFF).
- No cream, beige, yellow, or gray background undertones.
- Preserve visible paint texture within the pet itself.
- No background texture, scenery, shadows, or additional objects.

Subject fidelity
Preserve the customer's pet's recognizable:
- Breed-specific facial structure.
- Eye shape and color.
- Nose shape and pigmentation.
- Ear shape and placement.
- Natural coat color.
- Distinctive markings and patterns.
- Individual facial characteristics.
Adapt the exaggerated perspective naturally to each breed's muzzle length and anatomy.

Do not transfer the Dalmatian's spots, coat color, ear shape, or physical characteristics to the customer's pet.

Strict exclusions
- No photorealism.
- No glossy 3D rendering.
- No cartoon or animated movie aesthetic.
- No vector illustration.
- No plastic-looking fur or facial features.
- No exaggerated eye size.
- No excessive individual fur detailing.
- No heavy impasto.
- No visible camera lens or fisheye border.
- No accessories or clothing.
- No scenery or furniture.
- No text, pet name, signature, frame, mat, or watermark.
The finished artwork should feel like a playful, collectible contemporary art print from an independent design-led gallery. It should balance humor, emotional connection, recognizable pet identity, and premium artistic execution.

Prioritize the intimate, exaggerated nose-first perspective while maintaining the consistent matte painting aesthetic of the Character collection.`;

export function boopTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Boop generation purpose.');
  return {
    design_id: BOOP_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${BOOP_PROMPT_VERSION}-final` : BOOP_PROMPT_VERSION,
    reference_version: BOOP_REFERENCE_VERSION, generation_prompt: BOOP_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Boop.',
    design_prompt: 'Image A is the fixed Dalmatian artwork reference; Image B is the sole pet identity reference.',
    composition: 'Extreme nose-first close-up; enlarged nose 45–60% of canvas width, both eyes visible, 20–25% negative space above',
    palette: 'Natural pet coat colors and rich matte pigments on uniform pure white #FFFFFF',
    positioning: 'Lower-center enlarged nose, relaxed eyes above, naturally framing ears; crop lower muzzle and body at bottom',
    background: '#FFFFFF', negative_constraints: 'See generation_prompt strict exclusions',
    normalization_background: '#FFFFFF', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}