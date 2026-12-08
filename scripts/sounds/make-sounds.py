# Makes the eHealth AI notification sounds (original, synthesised). Needs numpy; then convert with ffmpeg:
#   for n in eh-chime eh-ring; do ffmpeg -i $n.wav -b:a 96k $n.mp3; ffmpeg -i $n.wav -c:a libvorbis -q:a 4 $n.ogg; done
import numpy as np, wave
SR = 44100
def note(freq, dur, decay, harm=((1,1.0),(2,0.35),(3,0.12),(4.2,0.06)), attack=0.004):
    t = np.arange(int(SR*dur))/SR
    s = sum(a*np.sin(2*np.pi*freq*h*t)*np.exp(-t*decay*(1+0.6*(h-1))) for h,a in harm)
    env = np.minimum(1, t/attack)
    return s*env
def place(buf, sig, at):
    i = int(at*SR); buf[i:i+len(sig)] += sig[:max(0, len(buf)-i)]
def write(name, x):
    x = x/np.max(np.abs(x))*0.89
    # short fade at both ends so loops don't click
    f = int(0.01*SR); x[:f] *= np.linspace(0,1,f); x[-f:] *= np.linspace(1,0,f)
    with wave.open(name,'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((x*32767).astype('<i2').tobytes())

# eHealth chime: soft rising two-note bell (G5 -> D6), ~1.4 s
chime = np.zeros(int(SR*1.5))
bell = ((1,1.0),(2.0,0.25),(3.01,0.1),(5.4,0.03))
place(chime, note(783.99, 1.2, 4.5, bell), 0.0)
place(chime, note(1174.66, 1.3, 3.8, bell), 0.16)
write('eh-chime.wav', chime)

# eHealth ring: bright marimba-like arpeggio played twice, then a pause; ~3 s, loops cleanly
ring = np.zeros(int(SR*3.0))
mar = ((1,1.0),(3.98,0.28),(9.9,0.06))
seq = [1046.5, 1318.5, 1568.0, 2093.0, 1568.0, 1318.5]
for rep in range(2):
    for i,f in enumerate(seq):
        place(ring, note(f, 0.5, 9.0, mar), rep*1.05 + i*0.15)
write('eh-ring.wav', ring)
