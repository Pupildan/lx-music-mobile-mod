import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Animated, Easing, StyleSheet, TouchableOpacity, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'
import type { ReactElement } from 'react'
import { type COMPONENT_IDS } from '@/config/constant'

// 纯 JS 动画抽屉：替代原生 DrawerLayoutAndroid。
// 原生抽屉在"被其他屏幕压顶再返回"后原生状态会损坏（scrim 出现但内容空白、界面锁死），
// 各种补丁（宽度抖动/延迟打开/重建内容）都治标不治本，故整体替换为 JS 实现：
// 面板与遮罩均为普通 RN 视图 + Animated 动画，无原生状态机，不存在该类损坏。
// 注意：不提供原生抽屉的边缘手势，开/关由菜单按钮与点击遮罩驱动。

const ANIM_DURATION = 240

interface Props {
  visibleNavNames?: COMPONENT_IDS[] // 兼容旧 API，JS 抽屉无需处理
  widthPercentage: number
  widthPercentageMax?: number
  drawerPosition?: 'left' | 'right'
  renderNavigationView: () => ReactElement
  drawerBackgroundColor?: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

export interface DrawerLayoutFixedType {
  openDrawer: () => void
  closeDrawer: () => void
  fixWidth: () => void
}

const DrawerLayoutFixed = forwardRef<DrawerLayoutFixedType, Props>(({
  widthPercentage, widthPercentageMax, drawerPosition = 'left',
  renderNavigationView, drawerBackgroundColor, style, children,
}, ref) => {
  const [drawerWidth, setDrawerWidth] = useState(0)
  const [visible, setVisible] = useState(false)
  const anim = useRef(new Animated.Value(0)).current
  const widthRef = useRef(0)
  const openRef = useRef(false)
  const visibleRef = useRef(false)
  const openPendingRef = useRef(false)

  const isLeft = drawerPosition != 'right'

  const setVisibleSafe = useCallback((val: boolean) => {
    visibleRef.current = val
    setVisible(val)
  }, [])

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const width = e.nativeEvent.layout.width
    if (!width || widthRef.current == width) return
    widthRef.current = width
    const wp = Math.floor(width * widthPercentage)
    setDrawerWidth(widthPercentageMax ? Math.min(wp, widthPercentageMax) : wp)
    // 布局未完成时请求过打开：宽度就绪后补开
    if (openPendingRef.current) {
      openPendingRef.current = false
      requestAnimationFrame(() => { drawerRef.current?.openDrawer() })
    }
  }, [widthPercentage, widthPercentageMax])

  const doOpenAnim = useCallback(() => {
    Animated.timing(anim, {
      toValue: 1,
      duration: ANIM_DURATION,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start()
  }, [anim])

  const openDrawer = useCallback(() => {
    openRef.current = true
    if (!widthRef.current) {
      openPendingRef.current = true
      return
    }
    if (!visibleRef.current) {
      setVisibleSafe(true) // 挂载后由 effect 启动动画
    } else {
      doOpenAnim()
    }
  }, [doOpenAnim, setVisibleSafe])

  const closeDrawer = useCallback(() => {
    openRef.current = false
    Animated.timing(anim, {
      toValue: 0,
      duration: ANIM_DURATION,
      easing: Easing.in(Easing.quad),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !openRef.current) setVisibleSafe(false)
    })
  }, [anim, setVisibleSafe])

  const drawerRef = useRef<DrawerLayoutFixedType>({ openDrawer, closeDrawer, fixWidth: () => {} })
  // 保持 ref 里的方法始终最新
  drawerRef.current = { openDrawer, closeDrawer, fixWidth: () => {} }

  // 面板挂载后下一帧启动打开动画；若期间用户又请求关闭则放弃
  useEffect(() => {
    if (!visible) return
    const h = requestAnimationFrame(() => {
      if (openRef.current) doOpenAnim()
    })
    return () => { cancelAnimationFrame(h) }
  }, [visible, doOpenAnim])

  useImperativeHandle(ref, () => ({
    openDrawer() {
      drawerRef.current.openDrawer()
    },
    closeDrawer() {
      drawerRef.current.closeDrawer()
    },
    fixWidth() {
      // JS 抽屉无需宽度修复，保留 API 兼容旧调用方
    },
  }), [])

  const panelTranslate = useMemo(() => anim.interpolate({
    inputRange: [0, 1],
    outputRange: isLeft ? [-drawerWidth, 0] : [drawerWidth, 0],
  }), [anim, drawerWidth, isLeft])

  return (
    <View style={[{ flex: 1 }, style]} onLayout={handleLayout}>
      {children}
      {
        visible
          ? (
            <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
              <Animated.View
                style={[
                  StyleSheet.absoluteFill,
                  {
                    backgroundColor: 'rgba(0, 0, 0, 0.45)',
                    opacity: anim,
                  },
                ]}
              >
                <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={closeDrawer} />
              </Animated.View>
              <Animated.View
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  width: drawerWidth,
                  left: isLeft ? 0 : undefined,
                  right: isLeft ? undefined : 0,
                  backgroundColor: drawerBackgroundColor,
                  transform: [{ translateX: panelTranslate }],
                  elevation: 1,
                }}
              >
                {renderNavigationView()}
              </Animated.View>
            </View>
            )
          : null
      }
    </View>
  )
})

export default DrawerLayoutFixed
