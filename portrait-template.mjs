import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

// Replaces At Rest; the stable ID preserves existing artwork/order provenance.
export const PORTRAIT_DESIGN_ID = 'oil-2';
export const PORTRAIT_PROMPT_VERSION = 'character-portrait-v1';
export const PORTRAIT_REFERENCE_VERSION = 'character-portrait-reference-v1';
export const PORTRAIT_MASTER_PROMPT = `Create a refined, contemporary painted portrait of the pet in Image B, closely matching the artistic direction of Image A.

Image A defines the artistic medium, composition, brushwork, finish, level of realism, and overall style.
Image B defines the pet’s identity, physical characteristics, and recognizable expression.

Artistic direction
- Contemporary figurative pet portrait.
- Matte, gouache-inspired painting with subtle painterly texture.
- Smooth, rich color application with visible but restrained brushwork.
- Clean, simplified shapes with selectively realistic facial features.
- Sophisticated, minimal, design-forward aesthetic.
- Softly imperfect hand-painted edges.
- No cartoon rendering and no photorealistic fur-by-fur detail.
- The final artwork should feel premium, collectible, and tasteful.
The painting should feel elevated and artistic, but still commercially accessible and easy to love.

Composition
- Head-and-upper-chest portrait.
- Show the pet facing mostly forward or in a soft three-quarter pose.
- Both eyes should be clearly visible.
- Include the upper chest and, when compositionally appropriate, the front paws lightly resting at the bottom edge.
- Position the pet centrally or slightly off-center for a calm, balanced composition.
- Maintain generous negative space around the pet.
- Crop naturally without showing the full body.
- Preserve a clean, minimal 3:4 portrait layout.

Expression
- Warm, calm, affectionate, and recognizable.
- Natural eye contact or a subtle near-camera gaze.
- Expression should feel gentle and emotionally appealing.
- Avoid exaggerated smiles, cartoon expressions, or human-like emotion.

Color and background
- Preserve the customer pet’s natural coat colors and markings.
- Use a clean pure white background (#FFFFFF).
- No scenery, interior, props, shadows, or decorative elements.
- No cream, beige, gray, or yellow background cast.
- Keep the focus entirely on the pet.
- Background should feel crisp and modern, while the pet retains soft painterly texture.

Subject fidelity
Preserve the pet’s recognizable:
- Facial structure
- Breed-specific proportions
- Eye shape and color
- Nose shape and color
- Ear shape and placement
- Coat color and pattern
- Distinctive markings
- General personality and expression
The artwork should clearly feel like the customer’s actual pet, not a generic breed illustration.

Style boundaries
The portrait should sit between realism and stylization:
- More polished and recognizable than a rough sketch
- More artistic and premium than a typical digital pet portrait
- More natural and emotionally resonant than an exaggerated Character pose like The Boop
This design should feel like the anchor bestseller of the Character collection.

Strict exclusions
- No photorealism
- No glossy 3D rendering
- No vector illustration
- No cartoon or animated-movie style
- No interior scenes
- No furniture or props
- No clothing or accessories
- No text or pet name
- No frame, mat, signature, or watermark
- No heavy impasto
- No over-detailed fur strands
- No dramatic lighting effects
- No artificial vignette
The finished artwork should feel like a timeless, premium, modern painted portrait that customers would proudly display in their home.

Prioritize recognizability, warmth, simplicity, and tasteful painterly execution.`;

export function portraitTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Portrait generation purpose.');
  return {
    design_id: PORTRAIT_DESIGN_ID,
    prompt_version: purpose === 'final' ? `${PORTRAIT_PROMPT_VERSION}-final` : PORTRAIT_PROMPT_VERSION,
    reference_version: PORTRAIT_REFERENCE_VERSION, generation_prompt: PORTRAIT_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Portrait in Character.',
    design_prompt: 'Image A defines painting style only; Image B defines the sole pet identity and expression.',
    composition: 'Head and upper chest, both eyes visible, mostly forward or soft three-quarter pose; generous negative space',
    palette: 'Natural pet coat colors and restrained matte pigments on uniform pure white #FFFFFF',
    positioning: 'Calm central or slightly off-center portrait; natural lower chest crop, optional paws at bottom edge; no full body',
    background: '#FFFFFF', negative_constraints: 'See generation_prompt strict exclusions',
    normalization_background: '#FFFFFF', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}