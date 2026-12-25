# ML Kit (the code scanner) builds each registrar its manifest names by reflection. Its own rule keeps
# only the class: R8's full mode then drops the constructor, and opening the scanner throws.
-keepclassmembers class * implements com.google.firebase.components.ComponentRegistrar {
    <init>();
}
