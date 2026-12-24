// Writes checksums of VFPU results and a dump of a drawn frame, to compare two builds of the emulator.
#include <pspkernel.h>
#include <pspdisplay.h>
#include <pspgu.h>
#include <pspgum.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
PSP_MODULE_INFO("check", 0, 1, 1);
PSP_MAIN_THREAD_ATTR(THREAD_ATTR_USER | THREAD_ATTR_VFPU);
#define N 4096
static union { float f[N * 4]; unsigned u[N * 4]; } __attribute__((aligned(16))) in;
static unsigned rnd = 12345;
static unsigned r32(void) { rnd ^= rnd << 13; rnd ^= rnd >> 17; rnd ^= rnd << 5; return rnd; }
static unsigned crc(const unsigned *p, int n, unsigned h) { while (n--) { unsigned v = *p++; if ((v & 0x7fffffff) > 0x7f800000) v = 0x7fc00000; h = (h ^ v) * 16777619u; h ^= h >> 15; } return h; }
static char text[8192]; static int len;
#define LOAD "lv.q C000, 0(%0)\nlv.q C010, 16(%0)\nlv.q C020, 32(%0)\nlv.q C030, 48(%0)\nlv.q C100, 64(%0)\nlv.q C110, 80(%0)\nlv.q C120, 96(%0)\nlv.q C130, 112(%0)\nvzero.q C200\nvzero.q C210\nvzero.q C220\nvzero.q C230\n"
#define STORE "sv.q C200, 0(%1)\nsv.q C210, 16(%1)\nsv.q C220, 32(%1)\nsv.q C230, 48(%1)\n"
#define OP(name, code) { unsigned h = 2166136261u; for (int i = 0; i + 32 <= N * 4; i += 16) { unsigned __attribute__((aligned(16))) o[16]; __asm__ volatile(LOAD code "\n" STORE : : "r"(&in.f[i]), "r"(o) : "memory"); h = crc(o, 16, h); } len += sprintf(text + len, "%s %08x\n", name, h); }
static void ops(const char *set) {
	len += sprintf(text + len, "[%s]\n", set);
	OP("vadd.q", "vadd.q C200, C000, C100"); OP("vadd.t", "vadd.t C200, C000, C100"); OP("vadd.p", "vadd.p C200, C000, C100"); OP("vsub.q", "vsub.q C200, C000, C100");
	OP("vmul.q", "vmul.q C200, C000, C100"); OP("vdiv.q", "vdiv.q C200, C000, C100"); OP("vscl.q", "vscl.q C200, C000, S100"); OP("vscl.t", "vscl.t C200, C000, S101");
	OP("vdot.q", "vdot.q S200, C000, C100"); OP("vdot.t", "vdot.t S200, C000, C100"); OP("vdot.p", "vdot.p S200, C000, C100"); OP("vhdp.q", "vhdp.q S200, C000, C100"); OP("vhdp.t", "vhdp.t S200, C000, C100");
	OP("vabs.q", "vabs.q C200, C000"); OP("vneg.q", "vneg.q C200, C000"); OP("vmov.q", "vmov.q C200, C000[y,-x,|w|,1]"); OP("vsat0.q", "vsat0.q C200, C000"); OP("vsat1.q", "vsat1.q C200, C000");
	OP("vmin.q", "vmin.q C200, C000, C100"); OP("vmax.q", "vmax.q C200, C000, C100"); OP("vfad.q", "vfad.q S200, C000"); OP("vavg.q", "vavg.q S200, C000");
	OP("vmmul.q", "vmmul.q M200, M000, M100"); OP("vmmul.t", "vmmul.t M200, M000, M100"); OP("vmmulE.q", "vmmul.q M200, E000, M100"); OP("vtfm4.q", "vtfm4.q C200, M000, C100"); OP("vtfm3.t", "vtfm3.t C200, M000, C100"); OP("vhtfm4.t", "vhtfm4.q C200, M000, C100"); OP("vmscl.q", "vmscl.q M200, M000, S100");
	OP("vcrsp.t", "vcrsp.t C200, C000, C100"); OP("vqmul.q", "vqmul.q C200, C000, C100"); OP("vi2f.q", "vi2f.q C200, C000, 7"); OP("vf2in.q", "vf2in.q C200, C000, 4"); OP("vf2iz.q", "vf2iz.q C200, C000, 4"); OP("vf2iu.q", "vf2iu.q C200, C000, 4"); OP("vf2id.q", "vf2id.q C200, C000, 4");
	OP("vc2i.s", "vc2i.s C200, S000"); OP("vs2i.p", "vs2i.p C200, C000"); OP("vus2i.p", "vus2i.p C200, C000"); OP("vi2uc.q", "vi2uc.q S200, C000"); OP("vi2c.q", "vi2c.q S200, C000"); OP("vi2us.q", "vi2us.q C200, C000"); OP("vi2s.q", "vi2s.q C200, C000");
	OP("vcmovt.q", "vcmp.q LT, C000, C100\nvcmovt.q C200, C000, 6"); OP("vcmp", "vcmp.q GE, C000, C100\nmfvc $8, $131\nmtv $8, S200"); OP("vsqrt.q", "vsqrt.q C200, C000"); OP("vrcp.q", "vrcp.q C200, C000"); OP("vrsq.q", "vrsq.q C200, C000"); OP("vsin.q", "vsin.q C200, C000"); OP("vocp.q", "vocp.q C200, C000"); OP("vbfy1.q", "vbfy1.q C200, C000"); OP("vsrt1.q", "vsrt1.q C200, C000");
}
static unsigned int __attribute__((aligned(16))) list[65536];
static unsigned char __attribute__((aligned(16))) verts[256 * 64]; static unsigned int __attribute__((aligned(64))) fb[512 * 272];
int main(void) {
	for (int i = 0; i < N * 4; i++) in.f[i] = ((int)(r32() % 2000001) - 1000000) / 5000.0f;
	ops("normal");
	for (int i = 0; i < N * 4; i++) in.u[i] = r32();
	ops("bits");
	static const unsigned sp[] = { 0, 0x80000000, 0x3f800000, 0xbf800000, 0x7f800000, 0xff800000, 0x7fc00000, 0x7f800001, 1, 0x007fffff, 0x00800000, 0x7f7fffff, 0x4b000001, 0x3effffff, 0x40200000, 0x3f000000 };
	for (int i = 0; i < N * 4; i++) in.u[i] = sp[r32() % 16];
	ops("special");
	SceUID f = sceIoOpen("ms0:/check.txt", PSP_O_WRONLY | PSP_O_CREAT | PSP_O_TRUNC, 0777); sceIoWrite(f, text, len); sceIoClose(f);

	sceGuInit(); sceGuStart(GU_DIRECT, list);
	sceGuDrawBuffer(GU_PSM_8888, (void *)0, 512); sceGuDispBuffer(480, 272, (void *)(512 * 272 * 4), 512); sceGuDepthBuffer((void *)(512 * 272 * 8), 512);
	sceGuOffset(2048 - 240, 2048 - 136); sceGuViewport(2048, 2048, 480, 272); sceGuDepthRange(65535, 0); sceGuScissor(0, 0, 480, 272); sceGuEnable(GU_SCISSOR_TEST); sceGuDepthFunc(GU_GEQUAL); sceGuEnable(GU_DEPTH_TEST);
	sceGuFinish(); sceGuSync(0, 0); sceDisplayWaitVblankStart(); sceGuDisplay(1);
	static const struct { int fmt, size; } fmts[] = {
		{ GU_WEIGHTS(4) | GU_WEIGHT_8BIT | GU_COLOR_8888 | GU_NORMAL_8BIT | GU_VERTEX_16BIT, 0 }, { GU_WEIGHTS(8) | GU_WEIGHT_32BITF | GU_COLOR_8888 | GU_NORMAL_32BITF | GU_VERTEX_32BITF, 1 },
		{ GU_WEIGHTS(3) | GU_WEIGHT_16BIT | GU_COLOR_5650 | GU_NORMAL_16BIT | GU_VERTEX_16BIT, 0 }, { GU_COLOR_4444 | GU_VERTEX_8BIT, 0 }, { GU_COLOR_5551 | GU_VERTEX_32BITF | GU_NORMAL_32BITF, 1 }, { GU_WEIGHTS(2) | GU_WEIGHT_8BIT | GU_COLOR_8888 | GU_NORMAL_8BIT | GU_VERTEX_32BITF, 1 } };
	unsigned *dump = (unsigned *)((unsigned)fb | 0x40000000);
	for (int page = 0; page < 3; page++) {
		memset(list, 0, 64); sceGuStart(GU_DIRECT, list);
		sceGuClearColor(0xff402010); sceGuClearDepth(0); sceGuClear(GU_COLOR_BUFFER_BIT | GU_DEPTH_BUFFER_BIT);
		sceGumMatrixMode(GU_PROJECTION); sceGumLoadIdentity(); sceGumPerspective(60, 16.0f / 9, 0.5f, 100); sceGumMatrixMode(GU_VIEW); sceGumLoadIdentity();
		if (page) { ScePspFVector3 d = { 0.3f, 0.5f, 1 }; sceGuEnable(GU_LIGHTING); sceGuEnable(GU_LIGHT0); sceGuLight(0, page == 1 ? GU_DIRECTIONAL : GU_POINTLIGHT, GU_DIFFUSE_AND_SPECULAR, &d); sceGuLightColor(0, GU_DIFFUSE, 0xffffffff); sceGuLightColor(0, GU_SPECULAR, 0xff808080); sceGuLightAtt(0, 1, 0, 0); sceGuAmbient(0xff303030); sceGuSpecular(4); }
		int at = 0;
		for (unsigned k = 0; k < sizeof(fmts) / sizeof(fmts[0]); k++) {
			unsigned char *start = verts + at;
			int fm = fmts[k].fmt, nw = (fm & GU_WEIGHT_BITS) ? ((fm >> 14) & 7) + 1 : 0;
			for (int r = 0; r < 4; r++) for (int c = 0; c < 2 + 6; c++) {
				unsigned char *v = verts + at, *s = v; int al = 1;
#define PUT(T, x) { while ((v - s) % sizeof(T)) v++; *(T *)v = (T)(x); v += sizeof(T); if (sizeof(T) > al) al = sizeof(T); }
				for (int w = 0; w < nw; w++) { float x = (w == (r & 1) || w == nw - 1) ? 0.5f : 0; int t = fm & GU_WEIGHT_BITS; if (t == GU_WEIGHT_8BIT) PUT(unsigned char, x * 128) else if (t == GU_WEIGHT_16BIT) PUT(unsigned short, x * 32768) else PUT(float, x) }
				unsigned col = 0xff000000 | (r * 60 + 40) << 16 | (c * 30 + 20) << 8 | (k * 40); if ((fm & GU_COLOR_BITS) == GU_COLOR_8888) PUT(unsigned, col) else PUT(unsigned short, col >> 3 ^ (r * 4000 + c * 700))
				float a = c * 2 * GU_PI / 8, x[3] = { cosf(a) * 0.12f, r * 0.12f, sinf(a) * 0.12f }, nn[3] = { cosf(a), 0, sinf(a) };
				for (int j = 0; j < 3; j++) { int t = fm & GU_NORMAL_BITS; if (t == GU_NORMAL_8BIT) PUT(signed char, nn[j] * 127) else if (t == GU_NORMAL_16BIT) PUT(short, nn[j] * 32767) else if (t) PUT(float, nn[j]) }
				for (int j = 0; j < 3; j++) { int t = fm & GU_VERTEX_BITS; if (t == GU_VERTEX_8BIT) PUT(signed char, x[j] * 127) else if (t == GU_VERTEX_16BIT) PUT(short, x[j] * 32767) else PUT(float, x[j]) }
				while ((v - s) % al) v++;
				at = v - verts;
			}
			at = (at + 15) & ~15;
			static unsigned short idx[8 * 3 * 6]; int n = 0; for (int r = 0; r < 3; r++) for (int c = 0; c < 8; c++) { int p = r * 8 + c, q = r * 8 + (c + 1) % 8; idx[n++] = p; idx[n++] = p + 8; idx[n++] = q; idx[n++] = q; idx[n++] = p + 8; idx[n++] = q + 8; }
			sceKernelDcacheWritebackAll();
			for (int b = 0; b < 8; b++) { ScePspFMatrix4 m; ScePspFVector3 rot = { 0.1f * b, 0.05f * k, 0.12f * b }; gumLoadIdentity(&m); gumRotateXYZ(&m, &rot); sceGuBoneMatrix(b, &m); }
			sceGumMatrixMode(GU_MODEL); sceGumLoadIdentity(); ScePspFVector3 pos = { ((int)(k % 3) - 1) * 0.7f, k / 3 ? -0.45f : 0.1f, -1.2f }, rot = { 0.3f, 0.2f * k, 0 }; sceGumTranslate(&pos); sceGumRotateXYZ(&rot);
			sceGumDrawArray(GU_TRIANGLES, fm | GU_INDEX_16BIT | GU_TRANSFORM_3D, n, idx, start);
		}
		sceGuCopyImage(GU_PSM_8888, 0, 0, 480, 272, 512, (void *)0x04000000, 0, 0, 512, fb); sceGuTexSync();
		sceGuFinish(); sceGuSync(0, 0);
		char name[32]; sprintf(name, "ms0:/check%d.raw", page);
		f = sceIoOpen(name, PSP_O_WRONLY | PSP_O_CREAT | PSP_O_TRUNC, 0777); sceIoWrite(f, dump, 512 * 272 * 4); sceIoClose(f);
	}
	f = sceIoOpen("ms0:/crowd.txt", PSP_O_WRONLY | PSP_O_CREAT | PSP_O_TRUNC, 0777); sceIoWrite(f, "{\"frame\":1}", 11); sceIoClose(f);
	for (;;) { sceDisplayWaitVblankStart(); sceGuSwapBuffers(); }
}
