//! Loops over every pixel of a TV picture, in rows of premultiplied RGBA.
//! Where a picture is, what is on it and who may see it stays with the app.

/// Two neighbouring pixels of a source, and how much of the second to use in
/// parts of 256.
pub struct Sample {
    pub at: usize,
    pub near: usize,
    pub far: usize,
    pub part: u32,
}

/// Draw one row of a scaled picture over the pixels. `down` is how much of
/// the lower source row to use in parts of 256.
pub fn blend_row(pixels: &mut [u8], columns: &[Sample], [upper, lower]: [&[u8]; 2], down: u32) {
    let texel = |line: &[u8], at: usize| -> [u8; 4] {
        let at = at * 4;
        [line[at], line[at + 1], line[at + 2], line[at + 3]]
    };
    for (pixel, column) in pixels.as_chunks_mut::<4>().0.iter_mut().zip(columns) {
        let across = column.part;
        let mix = |line| {
            let (near, far) = (texel(line, column.near), texel(line, column.far));
            std::array::from_fn::<u32, 4, _>(|n| {
                u32::from(near[n]) * (256 - across) + u32::from(far[n]) * across
            })
        };
        let (upper, lower) = (mix(upper), mix(lower));
        let color: [u32; 4] =
            std::array::from_fn(|n| (upper[n] * (256 - down) + lower[n] * down + 0x8000) >> 16);
        // Colours are stored with their alpha already in them.
        let under = 255 - color[3];
        for (value, color) in pixel.iter_mut().zip(color) {
            *value = (color + (u32::from(*value) * under + 127) / 255).min(255) as u8;
        }
    }
}

/// One row of a picture at half its size, from two rows of `width` pixels.
/// Each pixel is the average of four.
pub fn halve_rows(pixels: &mut [u8], [upper, lower]: [&[u8]; 2], width: usize) {
    for (x, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (a, b) = (x * 8, (x * 2 + 1).min(width - 1) * 4);
        for (n, value) in pixel.iter_mut().enumerate() {
            let sum = [upper[a + n], upper[b + n], lower[a + n], lower[b + n]]
                .into_iter()
                .map(u16::from)
                .sum::<u16>();
            *value = ((sum + 2) / 4) as u8;
        }
    }
}

/// The colours without their alpha.
pub fn rgb(pixels: &[u8]) -> Vec<u8> {
    let (pixels, _) = pixels.as_chunks::<4>();
    pixels.iter().flat_map(|p| [p[0], p[1], p[2]]).collect()
}

/// Mark each block of a row in which a colour differs by more than `rounding`.
pub fn mark_changes(changed: &mut [bool], [a, b]: [&[u8]; 2], block: usize, rounding: u8) {
    if a == b {
        return;
    }
    for (changed, (p, q)) in changed
        .iter_mut()
        .zip(a.chunks(block * 4).zip(b.chunks(block * 4)))
    {
        *changed |= p.iter().zip(q).any(|(p, q)| p.abs_diff(*q) > rounding);
    }
}
