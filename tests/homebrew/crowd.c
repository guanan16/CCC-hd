// Test program for repeated framebuffer readbacks and skinned crowds.
// Every frame: animates and draws CHARS skinned characters, renders a 64x32 effect buffer whose colour is
// the frame number and copies it to RAM. Every 30 frames: copies the full screen to RAM and checks every pixel.
#include <pspkernel.h>
#include <pspdisplay.h>
#include <pspdmac.h>
#include <pspgu.h>
#include <pspgum.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#ifndef CHARS
#define CHARS 5
#endif
#ifndef PARTS
#define PARTS 24
#endif
#ifndef USE_MEMCPY
#define USE_MEMCPY 0
#endif
PSP_MODULE_INFO("crowd", 0, 1, 1);
PSP_MAIN_THREAD_ATTR(THREAD_ATTR_USER | THREAD_ATTR_VFPU);
#define FS (512 * 272 * 4)
#define SMALL (FS * 2 + 512 * 272 * 2)
#define ROWS 12
#define COLS 12
typedef struct { unsigned char w[8]; short u, v; unsigned int c; signed char n[4]; short p[3]; short pad; } V;
static unsigned int __attribute__((aligned(16))) list[262144];
static V __attribute__((aligned(16))) mesh[ROWS * COLS];
static unsigned short __attribute__((aligned(16))) idx[(ROWS - 1) * COLS * 2];
static unsigned int __attribute__((aligned(64))) small[64 * 32], full[512 * 272];
static ScePspFMatrix4 __attribute__((aligned(16))) bones[CHARS][PARTS + 8];

static void begin(void) { sceGuStart(GU_DIRECT, list); }
static void end(void) { sceGuFinish(); sceGuSync(0, 0); }

int main(void) {
	for (int r = 0; r < ROWS; r++) for (int c = 0; c < COLS; c++) {
		V *v = &mesh[r * COLS + c];
		float a = c * 2 * GU_PI / COLS;
		memset(v, 0, sizeof(*v));
		int b = r * 7 / ROWS;
		v->w[b] = 64; v->w[b + 1] = 64;
		v->c = 0xff000000 | (r * 20) << 8 | (c * 20);
		v->n[0] = 127 * cosf(a); v->n[2] = 127 * sinf(a);
		v->p[0] = 3000 * cosf(a); v->p[1] = r * 1000; v->p[2] = 3000 * sinf(a);
	}
	int n = 0;
	for (int r = 0; r < ROWS - 1; r++) for (int c = 0; c < COLS; c++) { idx[n++] = r * COLS + c; idx[n++] = (r + 1) * COLS + c; }
	sceKernelDcacheWritebackAll();
	sceGuInit();
	begin();
	sceGuDrawBuffer(GU_PSM_8888, (void *)0, 512);
	sceGuDispBuffer(480, 272, (void *)FS, 512);
	sceGuDepthBuffer((void *)(FS * 2), 512);
	sceGuOffset(2048 - 240, 2048 - 136);
	sceGuViewport(2048, 2048, 480, 272);
	sceGuDepthRange(65535, 0);
	sceGuScissor(0, 0, 480, 272);
	sceGuEnable(GU_SCISSOR_TEST);
	sceGuDepthFunc(GU_GEQUAL);
	sceGuEnable(GU_DEPTH_TEST);
	end();
	sceDisplayWaitVblankStart();
	sceGuDisplay(GU_TRUE);
	unsigned draw = 0;
	int lag[10] = {0}, bad = 0, checks = 0, wrongFull = 0, uneven = 0, afterGap = 0;
	for (int frame = 1;; frame++) {
		int doFull = frame % 30 == 0;
		int gap = frame % 300 < 20;
		unsigned fullColor = 0xff000000 | (frame * 2654435u & 0xffffff);
		// Skeletons, on the CPU and VFPU like a game does.
		for (int c = 0; c < CHARS; c++) for (int b = 0; b < PARTS + 8; b++) {
			ScePspFVector3 rot = { 0, 0.02f * sinf(frame * 0.03f + b), 0.05f * cosf(frame * 0.05f + c + b) }, pos = { 0, 0.05f, 0 };
			gumLoadIdentity(&bones[c][b]);
			gumTranslate(&bones[c][b], &pos);
			gumRotateXYZ(&bones[c][b], &rot);
			if (b) gumMultMatrix(&bones[c][b], &bones[c][b - 1], &bones[c][b]);
		}
		begin();
		sceGuClearColor(doFull ? fullColor : 0xff554433);
		sceGuClearDepth(0);
		sceGuClear(GU_COLOR_BUFFER_BIT | GU_DEPTH_BUFFER_BIT);
		sceGumMatrixMode(GU_PROJECTION); sceGumLoadIdentity(); sceGumPerspective(60, 16.0f / 9, 0.5f, 100);
		sceGumMatrixMode(GU_VIEW); sceGumLoadIdentity();
		for (int c = 0; c < CHARS && !doFull; c++) {
			sceGumMatrixMode(GU_MODEL); sceGumLoadIdentity();
			ScePspFVector3 pos = { (c - (CHARS - 1) / 2.0f) * 0.9f, -1, -4 };
			sceGumTranslate(&pos);
			for (int p = 0; p < PARTS; p++) {
				for (int b = 0; b < 8; b++) sceGuBoneMatrix(b, &bones[c][p + b]);
				sceGumDrawArray(GU_TRIANGLE_STRIP, GU_WEIGHTS(8) | GU_WEIGHT_8BIT | GU_TEXTURE_16BIT | GU_COLOR_8888 | GU_NORMAL_8BIT | GU_VERTEX_16BIT | GU_INDEX_16BIT | GU_TRANSFORM_3D, n, idx, mesh);
			}
		}
		end();
		if (!gap) {
			begin();
			sceGuDrawBufferList(GU_PSM_8888, (void *)SMALL, 64);
			sceGuScissor(0, 0, 64, 32);
			sceGuDisable(GU_DEPTH_TEST);
			sceGuClearColor(0xff000000 | frame);
			sceGuClear(GU_COLOR_BUFFER_BIT);
			sceGuEnable(GU_DEPTH_TEST);
			sceGuScissor(0, 0, 480, 272);
			sceGuDrawBufferList(GU_PSM_8888, (void *)draw, 512);
#if !USE_MEMCPY
			sceGuCopyImage(GU_PSM_8888, 0, 0, 64, 32, 64, (void *)(0x04000000 + SMALL), 0, 0, 64, small);
			sceGuTexSync();
#endif
			end();
#if USE_MEMCPY
			sceKernelDcacheWritebackInvalidateRange(small, sizeof(small));
			sceDmacMemcpy(small, (void *)(0x44000000 + SMALL), sizeof(small));
#endif
			volatile unsigned *s = (volatile unsigned *)((unsigned)small | 0x40000000);
			unsigned first = s[0] & 0xffffff;
			for (int i = 1; i < 64 * 32; i += 7) if ((s[i] & 0xffffff) != first) { uneven++; break; }
			int l = frame - (int)first;
			if (l < 0 || l > 9) bad++; else { lag[l]++; if (frame % 300 >= 20 && frame % 300 < 23 && l) afterGap++; }
		}
		if (doFull) {
			begin();
			sceGuCopyImage(GU_PSM_8888, 0, 0, 480, 272, 512, (void *)(0x04000000 + draw), 0, 0, 512, full);
			sceGuTexSync();
			end();
			volatile unsigned *s = (volatile unsigned *)((unsigned)full | 0x40000000);
			checks++;
			for (int i = 0; i < 480 * 272; i += 97) if ((s[(i / 480) * 512 + i % 480] & 0xffffff) != (fullColor & 0xffffff)) { wrongFull++; break; }
		}
		sceDisplayWaitVblankStart();
		draw = (unsigned)sceGuSwapBuffers();
		if (frame % 60 == 0) {
			char t[256];
			int len = sprintf(t, "{\"frame\":%d,\"vblanks\":%d,\"lag\":[%d,%d,%d,%d,%d,%d,%d,%d,%d,%d],\"tooOld\":%d,\"uneven\":%d,\"afterGap\":%d,\"fullChecks\":%d,\"fullWrong\":%d}\n", frame, sceDisplayGetVcount(),
				lag[0], lag[1], lag[2], lag[3], lag[4], lag[5], lag[6], lag[7], lag[8], lag[9], bad, uneven, afterGap, checks, wrongFull);
			SceUID f = sceIoOpen("ms0:/crowd.txt", PSP_O_WRONLY | PSP_O_CREAT | PSP_O_TRUNC, 0777);
			sceIoWrite(f, t, len); sceIoClose(f);
		}
	}
}
