// Server-side template provisioning only. The worker reads immutable database
// snapshots; it never imports collection-specific prompts or overrides models.
export const SKETCHBOOK_PROMPT_VERSION = 'sketchbook-wax-crayon-v1';
export const SKETCHBOOK_MODEL = 'gpt-image-2.6-sunburst';
export const SKETCHBOOK_MASTER_PROMPT = `Create a contemporary, hand-drawn illustration of the pet in Image B, matching the artistic style of Image A as closely as possible.

Image A defines the artistic style, visual language, stroke quality, composition, and level of abstraction.

Image B defines the pet's identity, facial structure, ear shape, muzzle, coat characteristics, proportions, distinctive markings, and personality.

Do not transfer the physical characteristics of the reference pet to the customer's pet.

### Artistic direction

- Use bold, coarse, black wax-crayon strokes with pronounced dry, grainy texture.
- Create loose, spontaneous, gestural marks that vary dramatically in thickness and pressure.
- Use a deliberately limited number of expressive strokes.
- Simplify the pet into recognizable, slightly exaggerated organic shapes.
- Render the eyes as small, solid, irregular black shapes without realistic highlights.
- Use bold, concentrated black marks for the nose and other defining features.
- Suggest fur through a few sweeping, expressive strokes rather than individual strands.
- Incorporate imperfect, broken, overlapping, and unfinished contours.
- Introduce subtle asymmetry and natural irregularity.
- Preserve generous negative space within and around the subject.
- Match the visual density and level of detail of Image A.

### Artistic interpretation
The artwork should feel intuitively drawn by a contemporary illustrator in a single spontaneous sitting.

Prioritize personality, charm, and artistic expression over anatomical precision. The result should feel sophisticated yet playful, intentionally imperfect, and suitable for a contemporary design-led art gallery.

The pet must remain recognizable without becoming a literal reproduction of the photograph.

### Composition

- Centered pet portrait.
- Natural, relaxed pose appropriate to the pet.
- Generous surrounding negative space.
- Consistent subject scale and visual margins across generations.
- Uniform warm off-white background (#FAF9F5).
- Pure black drawing marks.
- 3:4 portrait composition.
- Artwork only.

### Strict exclusions

- No photorealism.
- No realistic charcoal portraiture.
- No fine pencil lines.
- No detailed fur rendering.
- No cross-hatching or tonal shading.
- No smooth digital outlines.
- No gradients.
- No polished vector illustration.
- No excessive symmetry.
- No generic cartoon or clip-art aesthetic.
- No background objects or decorative elements.
- No frames, mats, typography, signatures, or watermarks.
The final artwork should appear as though it was created by the same illustrator, using the same physical drawing material and artistic technique as Image A.`;

export function sketchbookTemplate({ designId, referencePath, referenceHash, referenceVersion,
  samplePath, estimatedCost, promptVersion = SKETCHBOOK_PROMPT_VERSION,
  model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  return {
    design_id: designId, prompt_version: promptVersion, reference_version: referenceVersion,
    generation_prompt: SKETCHBOOK_MASTER_PROMPT, input_order: 'style-first',
    reference_paths: [referencePath], reference_hashes: [referenceHash], sample_path: samplePath,
    // Retain the existing generic template fields for catalog/admin compatibility.
    base_prompt: 'Use the complete versioned generation_prompt for this design.',
    design_prompt: 'Image A is style only; Image B is the customer pet identity.',
    composition: 'Centered 3:4 portrait with generous negative space', palette: 'Pure black marks',
    positioning: 'Natural relaxed pose, consistent subject scale and safe margins',
    background: '#FAF9F5', negative_constraints: 'See generation_prompt strict exclusions',
    target_ratio: '3:4', model, quality: 'medium', size: '1024x1536',
    output_format: 'png', normalization_background: '#FAF9F5', estimated_cost: estimatedCost,
    approved: false, active: false, featured: false,
  };
}