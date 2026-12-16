import { SKETCHBOOK_MODEL } from './sketchbook-template.mjs';

export const BATH_DESIGN_ID = 'lifestyle-0';
export const BATH_PROMPT_VERSION = 'lifestyle-bath-v1';
export const BATH_REFERENCE_VERSION = 'lifestyle-bath-reference-v1';
export const BATH_MASTER_PROMPT = `Create a sophisticated, quietly playful impressionist oil painting of the pet in Image B curiously peeking around a blue-and-white striped shower curtain while sitting inside an ivory bathtub filled with bubbles.

Closely match Image A's composition, perspective, artistic medium, brushwork, color palette and visual atmosphere.

Image A defines the artistic direction and environment. Image B defines the pet's identity and recognizable physical characteristics.

Artistic direction
- Contemporary impressionist oil painting.
- Rich, expressive impasto brushwork consistent with The Martini artwork.
- Visible, layered pigments and organic palette-knife marks.
- Thick, tactile paint application.
- Soft, imperfect painted edges.
- Selectively realistic facial features.
- Broad, confident brushstrokes throughout the environment.
- Contemporary European interior aesthetic.
- Understated visual humor.
- Premium independent-gallery quality.
The artwork should feel sophisticated, contemporary and collectible rather than antique, overly decorative or cartoonish.

Composition
Closely preserve the composition of Image A.
- Show a medium close-up of the pet sitting inside a curved ivory bathtub.
- Position the pet slightly right of center, peeking around the edge of the shower curtain.
- The pet's head should occupy approximately 40–45% of the artwork's width.
- Both eyes, the nose and most of the face must remain visible.
- Tilt the pet's head gently toward the viewer.
- Allow the curtain to partially conceal one side of the pet's body.
- Position the vertically striped shower curtain on the right side of the canvas.
- The curtain must extend continuously from the top to the bottom edge of the artwork.
- Include natural, flowing fabric folds.
- Position a polished silver gooseneck bathtub faucet on the left side.
- Include soft, loosely painted soap bubbles surrounding the pet's lower body.
- Show the curved bathtub rim and part of the bathtub in the lower portion of the composition.
- Maintain comfortable negative space above the pet's head.
- Crop the bathtub naturally at the bottom of the canvas.
Do not show the bathroom floor, ceiling or the top of the shower curtain.

Do not zoom out so far that the pet becomes small, or zoom in so closely that the bathroom context is lost.

Facial expression
- Curious, gentle and slightly mischievous.
- Warm, expressive eyes looking directly toward the viewer.
- Natural, subtle head tilt.
- Relaxed facial muscles.
- Closed mouth.
- Recognizable individual personality.
The expression should feel like the pet has unexpectedly peeked out from behind the shower curtain.

Avoid exaggerated expressions, oversized eyes or human-like facial features.

Fixed color palette
Use a rich, cool-toned palette with confident color contrast.
- French blue wall: #285575
- Deep blue curtain stripes: #2C5C80
- Soft chalk-white curtain stripes: #F1EEE7
- Neutral ivory bathtub: #EEEAE1
- Polished silver faucet: #B8BEC4
- Cool bubble highlights: #DCE5ED
These colors are approximate visual anchors. Preserve natural pigment variations, painterly highlights and layered shadows.

The blue should feel rich and sophisticated, not washed out, gray, electric or overly saturated.

White surfaces should remain clean and neutral. Avoid excessive beige, sepia or yellow undertones.

Maintain this environment and palette regardless of the customer's pet color.

Subject fidelity
Preserve the customer's pet's recognizable:
- Breed and species.
- Facial structure and muzzle.
- Eye shape and natural eye color.
- Ear shape and placement.
- Natural coat color.
- Fur length and texture.
- Distinctive markings.
- Individual facial characteristics.
Support both dogs and cats.

Adapt the peeking pose naturally to the pet's anatomy while preserving the overall scene and composition.

Do not transfer the reference Goldendoodle's golden coat, curly fur or facial characteristics to other pets.

Texture and lighting
- Soft, neutral daylight.
- Cool ambient lighting with natural tonal depth.
- Expressive clusters of paint representing fur.
- Broad, directional brushstrokes on the wall.
- Long, flowing painted strokes following the curtain folds.
- Subtle silver reflections on the faucet.
- Loosely painted translucent soap bubbles.
- Organic variations in paint thickness.
Avoid uniform digital texture across the entire artwork. The pet should receive the most expressive and detailed brushwork, while the surroundings remain simpler.

Strict exclusions
- No photorealism.
- No cartoon or vector illustration.
- No smooth digital rendering.
- No glossy 3D effects.
- No antique or sepia color grading.
- No gold or brass faucet.
- No bathroom floor or floor tiles.
- No short shower curtain.
- No rubber ducks.
- No towels wrapped around the pet's head.
- No clothing or accessories.
- No candles, plants or decorative objects.
- No excessive foam obscuring the pet's face.
- No additional animals or people.
- No text, pet name, frame, mat, signature or watermark.
The finished artwork should resemble a contemporary oil painting from a premium independent art gallery. Prioritize recognizable pet identity, rich cool-toned pigments, authentic painterly execution and subtle humor.

Output a single full-bleed 3:4 portrait artwork.`;

export function bathTemplate({ referencePath, referenceHash, samplePath, estimatedCost,
  purpose = 'preview', model = process.env.SKETCHBOOK_IMAGE_MODEL || SKETCHBOOK_MODEL }) {
  if (!['preview', 'final'].includes(purpose)) throw new Error('Invalid Bath generation purpose.');
  return {
    design_id: BATH_DESIGN_ID, style_id: 'lifestyle',
    prompt_version: purpose === 'final' ? `${BATH_PROMPT_VERSION}-final` : BATH_PROMPT_VERSION,
    reference_version: BATH_REFERENCE_VERSION, generation_prompt: BATH_MASTER_PROMPT,
    input_order: 'style-first', reference_paths: [referencePath], reference_hashes: [referenceHash],
    sample_path: samplePath, base_prompt: 'Use the complete versioned generation_prompt for The Bath in Lifestyle.',
    design_prompt: 'Image A defines the bathroom scene and painterly direction; Image B defines the sole pet identity.',
    composition: 'Medium close-up, pet peeking from right-side full-height blue-and-white curtain, ivory tub, bubbles and left silver gooseneck faucet',
    palette: 'French blue #285575, deep blue #2C5C80, chalk white #F1EEE7, ivory #EEEAE1, silver #B8BEC4, cool bubbles #DCE5ED',
    positioning: 'Pet slightly right of center; head 40–45% of artwork width; both eyes and nose visible, closed mouth and gentle tilt; natural lower tub crop',
    background: 'Cool French blue bathroom wall and full-height striped curtain matching Image A, full bleed',
    negative_constraints: 'See complete generation_prompt strict exclusions; never copy the reference Goldendoodle identity',
    normalization_background: '#FAF9F5', target_ratio: '3:4', model,
    quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png',
    estimated_cost: estimatedCost, approved: false, active: false, featured: false,
  };
}