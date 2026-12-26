// the loudest a downloaded mix gets, 1 dB under the most a file can hold
export const CEILING = 0.891;

// size of a WAV file's header, in bytes
export const HEADER = 44;

const text = (view: DataView, at: number, value: string) => {
	for (let i = 0; i < value.length; i++) {
		view.setUint8(at + i, value.charCodeAt(i));
	}
};

// how many frames are added up at a time. small enough that a block stays in
// the fastest part of the memory while every track is added to it.
const BLOCK = 1024;

// adds a block of one channel to the mix. a track that's shorter than the
// song is silent past its end.
const add = (
	mix: Float64Array,
	from: Float32Array,
	start: number,
	count: number
) => {
	const end = Math.min(count, from.length - start);
	for (let i = 0; i < end; i++) mix[i] += from[start + i];
};

// two tracks in one go is quicker than one after the other. both have to
// fill the block.
const addTwo = (
	mix: Float64Array,
	a: Float32Array,
	b: Float32Array,
	start: number,
	count: number
) => {
	for (let i = 0; i < count; i++) {
		mix[i] = mix[i] + a[start + i] + b[start + i];
	}
};

// the loudest sample of a block, or `peak` if that's louder
const loudest = (mix: Float64Array, count: number, peak: number) => {
	for (let i = 0; i < count; i++) {
		const value = mix[i];
		const size = value < 0 ? -value : value;
		if (size > peak) peak = size;
	}
	return peak;
};

// Writes a block of one channel as 16 bit samples, every other one from `at`
// on. The `| 0` rounds the same way Math.round does and is a lot faster. It
// only cuts off what's after the point, so a negative sample is moved above
// zero first (32768, and the half for rounding) and back down after.
const write = (
	out: Int16Array,
	at: number,
	mix: Float64Array,
	count: number,
	gain: number
) => {
	for (let i = 0, to = at; i < count; i++, to += 2) {
		const value = mix[i] * gain;
		out[to] =
			value < 0
				? value < -1
					? -0x8000
					: ((value * 0x8000 + 32768.5) | 0) - 0x8000
				: value > 1
					? 0x7fff
					: (value * 0x7fff + 0.5) | 0;
	}
};

// Adds tracks up and writes them straight into a 16 bit stereo WAV file.
// Every track is its left and right channel, `frames` samples long.
//
// A few tracks at full volume on top of each other go over what a file can
// hold and would come out distorted, so when the loudest sample of the sum
// is over the ceiling the whole mix is turned down until it fits. A mix that
// already fits is left as it is.
//
// The page can't do anything else while this runs, so it's built for speed.
// It goes a block at a time and writes while it looks for the loudest
// sample. Only a mix that turns out too loud is gone over again. The sum is
// never kept past its block, so a long song is only ever in memory as its
// tracks and the file.
export const encodeWav = (
	tracks: ReadonlyArray<readonly [Float32Array, Float32Array]>,
	frames: number,
	sampleRate: number
) => {
	const channels = 2;
	const bytes = frames * channels * 2;
	const file = new ArrayBuffer(HEADER + bytes);
	const view = new DataView(file);

	text(view, 0, "RIFF");
	view.setUint32(4, 36 + bytes, true);
	text(view, 8, "WAVE");
	text(view, 12, "fmt ");
	view.setUint32(16, 16, true);
	// plain PCM
	view.setUint16(20, 1, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channels * 2, true);
	view.setUint16(32, channels * 2, true);
	view.setUint16(34, 16, true);
	text(view, 36, "data");
	view.setUint32(40, bytes, true);

	// the samples are little endian in the file, and so is everything a browser
	// runs on
	const out = new Int16Array(file, HEADER);
	const mix = new Float64Array(BLOCK);

	// Goes over the whole song once and gives back its loudest sample. That's
	// only looked for the first time.
	const mixDown = (gain: number, look: boolean) => {
		let peak = 0;

		for (let start = 0; start < frames; start += BLOCK) {
			const count = Math.min(BLOCK, frames - start);

			for (let channel = 0; channel < channels; channel++) {
				mix.fill(0);

				for (let t = 0; t < tracks.length; t++) {
					const a = tracks[t][channel];
					const b = t + 1 < tracks.length ? tracks[t + 1][channel] : null;

					if (b && a.length >= start + count && b.length >= start + count) {
						addTwo(mix, a, b, start, count);
						t++;
					} else {
						add(mix, a, start, count);
					}
				}

				if (look) peak = loudest(mix, count, peak);

				// once it's too loud it's written again anyway
				if (!look || peak <= CEILING) {
					write(out, start * channels + channel, mix, count, gain);
				}
			}
		}

		return peak;
	};

	const peak = mixDown(1, true);
	if (peak > CEILING) mixDown(CEILING / peak, false);

	return file;
};
