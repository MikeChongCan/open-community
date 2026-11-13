package expo.modules.liveaudio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LiveAudioModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LiveAudio")
    Function("setSpeaker") { on: Boolean ->
      try {
        val audio = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return@Function
        if (on) {
          audio.mode = AudioManager.MODE_IN_COMMUNICATION
          val external = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in listOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
          ) }
          if (!external) {
            if (Build.VERSION.SDK_INT >= 31) audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let { audio.setCommunicationDevice(it) }
            else @Suppress("DEPRECATION") run { audio.isSpeakerphoneOn = true }
          }
        } else {
          if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice()
          else @Suppress("DEPRECATION") run { audio.isSpeakerphoneOn = false }
          audio.mode = AudioManager.MODE_NORMAL
        }
      } catch (_: Exception) { }
    }
  }
}
