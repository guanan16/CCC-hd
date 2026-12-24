// Writes three saves with Simplified Chinese descriptions, then shows the system's load list.
#include <pspkernel.h>
#include <pspdisplay.h>
#include <pspgu.h>
#include <psputility.h>
#include <string.h>
#include <stdio.h>
#include "icon0.h"
PSP_MODULE_INFO("savedlg", 0, 1, 0);
PSP_MAIN_THREAD_ATTR(THREAD_ATTR_USER | THREAD_ATTR_VFPU);
PSP_HEAP_SIZE_KB(4096);
static unsigned int __attribute__((aligned(16))) list[4096];
static char data[1024] __attribute__((aligned(64)));
static char names[][20] = { "0000", "0001", "0002", "" };
static SceUtilitySavedataParam p;

static void run(int mode, const char *slot) {
	memset(&p, 0, sizeof p);
	p.base.size = sizeof p; p.base.language = PSP_SYSTEMPARAM_LANGUAGE_CHINESE_TRADITIONAL; p.base.buttonSwap = PSP_UTILITY_ACCEPT_CIRCLE;
	p.base.graphicsThread = 0x11; p.base.accessThread = 0x13; p.base.fontThread = 0x12; p.base.soundThread = 0x10;
	p.mode = mode; p.overwrite = 1; p.focus = PSP_UTILITY_SAVEDATA_FOCUS_FIRSTLIST;
	strcpy(p.gameName, "TEST00050"); strcpy(p.saveName, slot); strcpy(p.fileName, "DATA.BIN"); p.saveNameList = names;
	p.dataBuf = data; p.dataBufSize = p.dataSize = sizeof data;
	if (mode == PSP_UTILITY_SAVEDATA_AUTOSAVE) {
		strcpy(p.sfoParam.title, "Save dialog test");
		strcpy(p.sfoParam.savedataTitle, "学院生活　校舍 １Ｆ走廊");
		sprintf(p.sfoParam.detail, "测试 角色[女](第%s档)\n总PLAY时间  0小时13分", slot);
		if (slot[3] == '2') for (int i = 0; i < 12; i++) strcat(p.sfoParam.detail, "\n很长的说明文字，用来检查自动换行和缩小是不是正确 long text");
		p.icon0FileData.buf = icon0; p.icon0FileData.bufSize = p.icon0FileData.size = sizeof icon0;
	}
	sceUtilitySavedataInitStart(&p);
	for (;;) {
		sceGuStart(GU_DIRECT, list); sceGuClearColor(0xff402010); sceGuClear(GU_COLOR_BUFFER_BIT); sceGuFinish(); sceGuSync(0, 0);
		int s = sceUtilitySavedataGetStatus();
		if (s == PSP_UTILITY_DIALOG_VISIBLE) sceUtilitySavedataUpdate(1);
		else if (s == PSP_UTILITY_DIALOG_QUIT) sceUtilitySavedataShutdownStart();
		else if (s == PSP_UTILITY_DIALOG_FINISHED || s == PSP_UTILITY_DIALOG_NONE) return;
		sceDisplayWaitVblankStart(); sceGuSwapBuffers();
	}
}
int main(void) {
	sceGuInit(); sceGuStart(GU_DIRECT, list);
	sceGuDrawBuffer(GU_PSM_8888, (void *)0, 512); sceGuDispBuffer(480, 272, (void *)0x88000, 512); sceGuDepthBuffer((void *)0x110000, 512);
	sceGuOffset(2048 - 240, 2048 - 136); sceGuViewport(2048, 2048, 480, 272); sceGuScissor(0, 0, 480, 272); sceGuEnable(GU_SCISSOR_TEST);
	sceGuFinish(); sceGuSync(0, 0); sceDisplayWaitVblankStart(); sceGuDisplay(GU_TRUE);
	for (int i = 0; i < 3; i++) run(PSP_UTILITY_SAVEDATA_AUTOSAVE, names[i]);
	for (;;) run(PSP_UTILITY_SAVEDATA_LISTLOAD, names[0]);
}
